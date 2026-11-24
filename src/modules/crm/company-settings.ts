import type { Prisma } from "@prisma/client";
import { companyContact } from "@/config/company.js";
import { recordAudit } from "@/lib/audit.js";
import { prisma } from "@/lib/prisma.js";
import type { UpdateCompanySettingsInput } from "./crm.validation.js";

export const COMPANY_SETTINGS_ID = "default";

export type CompanySettingsView = {
  id: string;
  legalName: string;
  email: string;
  phone: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  logoStorageKey: string | null;
  currency: string;
  timezone: string;
  dateFormat: string;
  invoicePrefix: string;
  paymentTermsDays: number;
  defaultTaxBps: number;
  staffRecordScope: "own" | "team";
  updatedAt: string | null;
};

type SettingsRow = {
  id: string;
  legalName: string;
  email: string;
  phone: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  logoStorageKey: string | null;
  currency: string;
  timezone: string;
  dateFormat: string;
  invoicePrefix: string;
  paymentTermsDays: number;
  defaultTaxBps: number;
  staffRecordScope: string;
  updatedAt: Date;
};

/** Values used when the singleton row has not been created yet. */
export function companySettingsFallback(): CompanySettingsView {
  const match = /^(.+?) - (.+), (.+) ([A-Z]{2}) (\d{5})$/.exec(companyContact.address);
  return {
    id: COMPANY_SETTINGS_ID,
    legalName: companyContact.name,
    email: companyContact.email,
    phone: companyContact.phoneDisplay,
    addressLine1: match?.[2] ?? companyContact.address,
    addressLine2: null,
    city: match?.[3] ?? "",
    state: match?.[4] ?? "",
    postalCode: match?.[5] ?? "",
    country: match?.[1] ?? "",
    logoStorageKey: null,
    currency: "usd",
    timezone: "Asia/Dhaka",
    dateFormat: "MMM D, YYYY",
    invoicePrefix: "INV",
    paymentTermsDays: 14,
    defaultTaxBps: 0,
    staffRecordScope: "own",
    updatedAt: null,
  };
}

function present(row: SettingsRow): CompanySettingsView {
  return {
    id: row.id,
    legalName: row.legalName,
    email: row.email,
    phone: row.phone,
    addressLine1: row.addressLine1,
    addressLine2: row.addressLine2,
    city: row.city,
    state: row.state,
    postalCode: row.postalCode,
    country: row.country,
    logoStorageKey: row.logoStorageKey,
    currency: row.currency,
    timezone: row.timezone,
    dateFormat: row.dateFormat,
    invoicePrefix: row.invoicePrefix,
    paymentTermsDays: row.paymentTermsDays,
    defaultTaxBps: row.defaultTaxBps,
    staffRecordScope: row.staffRecordScope === "team" ? "team" : "own",
    updatedAt: row.updatedAt.toISOString(),
  };
}

function snapshot(view: CompanySettingsView): Prisma.InputJsonObject {
  return {
    legalName: view.legalName,
    email: view.email,
    phone: view.phone,
    addressLine1: view.addressLine1,
    addressLine2: view.addressLine2,
    city: view.city,
    state: view.state,
    postalCode: view.postalCode,
    country: view.country,
    currency: view.currency,
    timezone: view.timezone,
    dateFormat: view.dateFormat,
    invoicePrefix: view.invoicePrefix,
    paymentTermsDays: view.paymentTermsDays,
    defaultTaxBps: view.defaultTaxBps,
    staffRecordScope: view.staffRecordScope,
  };
}

export async function getCompanySettings(): Promise<CompanySettingsView> {
  const row = await prisma.companySettings.findUnique({ where: { id: COMPANY_SETTINGS_ID } });
  return row ? present(row) : companySettingsFallback();
}

export async function updateCompanySettings(
  input: UpdateCompanySettingsInput,
  actor?: { actorId?: string | null; ip?: string | null },
): Promise<CompanySettingsView> {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.companySettings.findUnique({ where: { id: COMPANY_SETTINGS_ID } });
    const before = existing ? present(existing) : companySettingsFallback();
    const saved = await tx.companySettings.upsert({
      where: { id: COMPANY_SETTINGS_ID },
      create: {
        id: COMPANY_SETTINGS_ID,
        legalName: input.legalName ?? before.legalName,
        email: input.email ?? before.email,
        phone: input.phone ?? before.phone,
        addressLine1: input.addressLine1 ?? before.addressLine1,
        addressLine2: input.addressLine2 === undefined ? before.addressLine2 : input.addressLine2,
        city: input.city ?? before.city,
        state: input.state ?? before.state,
        postalCode: input.postalCode ?? before.postalCode,
        country: input.country ?? before.country,
        currency: input.currency ?? before.currency,
        timezone: input.timezone ?? before.timezone,
        dateFormat: input.dateFormat ?? before.dateFormat,
        invoicePrefix: input.invoicePrefix ?? before.invoicePrefix,
        paymentTermsDays: input.paymentTermsDays ?? before.paymentTermsDays,
        defaultTaxBps: input.defaultTaxBps ?? before.defaultTaxBps,
        staffRecordScope: input.staffRecordScope ?? before.staffRecordScope,
      },
      update: input,
    });
    const after = present(saved);
    await recordAudit(tx, {
      actorId: actor?.actorId,
      ip: actor?.ip,
      action: "company.settings",
      entityType: "CompanySettings",
      entityId: COMPANY_SETTINGS_ID,
      before: snapshot(before),
      after: snapshot(after),
    });
    return after;
  });
}
