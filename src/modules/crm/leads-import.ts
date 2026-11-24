import { AppError } from "@/utils/appError.js";
import { crmRecords, type AccessScope } from "./crm.records.js";
import { createLeadSchema } from "./crm.validation.js";

const IMPORT_ROW_CAP = 500;

const HEADER_ALIASES: Record<string, string> = {
  contact: "contact",
  name: "contact",
  "contact person": "contact",
  email: "email",
  company: "company",
  "company name": "company",
  country: "country",
  clienttype: "clientType",
  "client type": "clientType",
  niche: "niche",
  channel: "channel",
  source: "source",
  value: "value",
  "deal value": "value",
  notes: "notes",
  nextfollowup: "nextFollowUp",
  "next follow-up": "nextFollowUp",
  "next follow up": "nextFollowUp",
  ownerid: "ownerId",
  companyid: "companyId",
  contactid: "contactId",
};

export type LeadImportError = { row: number; message: string };

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const source = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === ",") {
      row.push(cell);
      cell = "";
      continue;
    }
    if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(cell);
      cell = "";
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = [];
      continue;
    }
    cell += char;
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((value) => value.trim() !== "")) rows.push(row);
  }
  return rows;
}

function headerKey(header: string) {
  return HEADER_ALIASES[header.trim().toLowerCase().replace(/\s+/g, " ")];
}

export async function importLeads(csv: string, actorId: string, access?: AccessScope) {
  const table = parseCsv(csv);
  if (!table.length) throw new AppError("CSV is empty", 400, "VALIDATION_ERROR");
  const headerRow = table[0];
  if (!headerRow) throw new AppError("CSV is empty", 400, "VALIDATION_ERROR");
  const headers = headerRow.map((header) => headerKey(header));
  if (!headers.includes("contact") || !headers.includes("email")) {
    throw new AppError("CSV needs contact and email columns", 400, "VALIDATION_ERROR");
  }
  const dataRows = table.slice(1);
  if (dataRows.length > IMPORT_ROW_CAP) {
    throw new AppError("CSV import is limited to 500 rows", 400, "VALIDATION_ERROR");
  }

  let created = 0;
  const errors: LeadImportError[] = [];
  for (let index = 0; index < dataRows.length; index += 1) {
    const row = index + 1;
    const cells = dataRows[index];
    if (!cells) continue;
    const record: Record<string, string> = {};
    cells.forEach((value, cellIndex) => {
      const key = headers[cellIndex];
      const trimmed = value.trim();
      if (key && trimmed) record[key] = trimmed;
    });
    const parsed = createLeadSchema.safeParse(record);
    if (!parsed.success) {
      errors.push({ row, message: parsed.error.issues.map((issue) => issue.message).join(", ") });
      continue;
    }
    try {
      const result = await crmRecords.createLead(parsed.data, actorId, access);
      if ("warnings" in result) {
        errors.push({
          row,
          message: result.warnings.map((warning) => warning.message).join(" ") || "This email already exists",
        });
        continue;
      }
      created += 1;
    } catch (error: unknown) {
      errors.push({ row, message: error instanceof Error ? error.message : "Could not import this row" });
    }
  }
  return { created, errors };
}
