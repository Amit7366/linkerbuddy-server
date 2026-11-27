import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  leadFindMany: vi.fn(),
  ledgerFindMany: vi.fn(),
  recordAudit: vi.fn(),
  sourceLabels: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: { lead: { findMany: m.leadFindMany }, financialTransaction: { findMany: m.ledgerFindMany } },
}));
vi.mock("@/lib/audit.js", () => ({ recordAudit: m.recordAudit }));
vi.mock("../finance/transactions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../finance/transactions.js")>();
  return { ...actual, buildWhere: vi.fn(async () => ({ postedOn: { gte: "from", lte: "to" } })), sourceLabels: m.sourceLabels };
});

import {
  EXPORT_BATCH,
  LEDGER_HEADER,
  addOneYear,
  csvCell,
  exportQuerySchema,
  formatCents,
  ledgerCells,
  parseDay,
  startExport,
} from "./export.js";

const actor = { actorId: "boss", ip: "127.0.0.1" };

async function collect(chunks: AsyncGenerator<string>) {
  let text = "";
  for await (const chunk of chunks) text += chunk;
  return text;
}

function lead(n: number, createdAt: Date) {
  return {
    id: `lead${String(n).padStart(4, "0")}`,
    name: `Lead ${n}`,
    email: `l${n}@example.test`,
    phone: null,
    company: null,
    website: null,
    country: null,
    source: "manual",
    status: "NEW",
    score: 0,
    dealValue: null,
    monthlyBudget: null,
    nextFollowUp: null,
    isCustomer: false,
    wonReason: null,
    lostReason: null,
    createdAt,
    updatedAt: createdAt,
    owner: null,
    companyAccount: null,
  };
}

describe("export range", () => {
  const parse = (from: string, to: string) => exportQuerySchema.safeParse({ from, to });

  it("allows up to one year and no more", () => {
    expect(parse("2026-01-01", "2026-12-31").success).toBe(true);
    expect(parse("2026-03-15", "2027-03-14").success).toBe(true);
    expect(parse("2026-01-01", "2027-01-01").success).toBe(false);
    expect(parse("2026-05-02", "2026-05-01").success).toBe(false);
  });

  it("keeps a leap-day start within a year and rejects impossible days", () => {
    expect(addOneYear(parseDay("2028-02-29")!).toISOString().slice(0, 10)).toBe("2029-02-28");
    expect(parse("2028-02-29", "2029-02-27").success).toBe(true);
    expect(parse("2028-02-29", "2029-02-28").success).toBe(false);
    expect(parse("2026-02-30", "2026-03-01").success).toBe(false);
    expect(exportQuerySchema.safeParse({ from: "2026-01-01", to: "2026-02-01", limit: 5 }).success).toBe(false);
  });
});

describe("csv cells", () => {
  it("quotes values and defuses spreadsheet formulas", () => {
    expect(csvCell('He said "hi"')).toBe('"He said ""hi"""');
    expect(csvCell("=HYPERLINK(1)")).toBe(`"'=HYPERLINK(1)"`);
    expect(csvCell("@SUM(A1)")).toBe(`"'@SUM(A1)"`);
    expect(csvCell("-cmd")).toBe(`"'-cmd"`);
    expect(csvCell("-$12.00")).toBe('"-$12.00"');
    expect(csvCell(-500)).toBe('"-500"');
  });

  it("formats amounts like the transaction screen", () => {
    expect(formatCents(123456789)).toBe("$1,234,567.89");
    expect(formatCents(-5)).toBe("-$0.05");
    expect(formatCents(0)).toBe("$0.00");
  });

  it("writes a ledger row with the screen's labels", () => {
    const cells = ledgerCells({
      id: "t1",
      postedOn: "2026-11-24",
      direction: "INCOME",
      polarity: "REVERSAL",
      category: "Credit note",
      amountCents: 500,
      sourceType: "CREDIT_NOTE",
      sourceId: "cn1",
      invoiceId: null,
      invoiceNumber: null,
      expenseId: null,
      partyName: null,
      paymentMethodId: null,
      paymentMethodName: null,
      memo: null,
      createdById: null,
      createdByName: null,
      createdAt: "2026-11-24T00:00:00.000Z",
    });
    expect(cells).toEqual(["2026-11-24", "Income", "Credit note", "Credit note", "", "", "$5.00", "Reversal", "", 500, "CREDIT_NOTE", "cn1"]);
    expect(cells).toHaveLength(LEDGER_HEADER.length);
  });
});

describe("startExport", () => {
  beforeEach(() => vi.clearAllMocks());

  it("pages leads after the last date and id so ties are neither skipped nor repeated", async () => {
    const at = new Date("2026-06-01T10:00:00Z");
    const first = Array.from({ length: EXPORT_BATCH }, (_, i) => lead(EXPORT_BATCH + 2 - i, at));
    m.leadFindMany.mockResolvedValueOnce(first).mockResolvedValueOnce([lead(1, at)]);
    const stream = await startExport("leads", { from: "2026-01-01", to: "2026-12-31" }, actor);
    const text = await collect(stream.chunks);

    expect(text.startsWith("﻿\"Created\"")).toBe(true);
    expect(text.trimEnd().split("\r\n")).toHaveLength(EXPORT_BATCH + 2);
    expect(m.leadFindMany).toHaveBeenCalledTimes(2);
    const firstWhere = m.leadFindMany.mock.calls[0]![0].where;
    expect(firstWhere.createdAt).toEqual({ gte: new Date("2026-01-01T00:00:00Z"), lt: new Date("2027-01-01T00:00:00Z") });
    const last = first[first.length - 1]!;
    expect(m.leadFindMany.mock.calls[1]![0].where.OR).toEqual([
      { createdAt: { lt: at } },
      { createdAt: at, id: { lt: last.id } },
    ]);
    expect(stream.filename).toBe("linkerbuddy-leads-2026-01-01-to-2026-12-31.csv");
    expect(m.recordAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "export.leads" }));
  });

  it("reads the ledger with the screen's filter and order", async () => {
    m.ledgerFindMany.mockResolvedValueOnce([]);
    const stream = await startExport("ledger", { from: "2026-01-01", to: "2026-03-31", direction: "INCOME" }, actor);
    const text = await collect(stream.chunks);
    expect(text).toBe(`﻿${LEDGER_HEADER.map((cell) => `"${cell}"`).join(",")}\r\n`);
    expect(m.ledgerFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { postedOn: { gte: "from", lte: "to" } },
        orderBy: [{ postedOn: "desc" }, { id: "desc" }],
      }),
    );
  });

  it("refuses ledger filters on a lead export before writing anything", async () => {
    await expect(
      startExport("leads", { from: "2026-01-01", to: "2026-02-01", direction: "INCOME" }, actor),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(m.recordAudit).not.toHaveBeenCalled();
  });
});
