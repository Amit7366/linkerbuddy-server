import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findMany: vi.fn(),
  sendQuietMail: vi.fn(),
  runReportDefinition: vi.fn(),
  deliveries: new Set<string>(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    savedReport: { findMany: m.findMany },
    savedReportDelivery: {
      createMany: vi.fn(async ({ data }: { data: { savedReportId: string; weekKey: string }[] }) => {
        let count = 0;
        for (const row of data) {
          const key = `${row.savedReportId}:${row.weekKey}`;
          if (!m.deliveries.has(key)) {
            m.deliveries.add(key);
            count += 1;
          }
        }
        return { count };
      }),
      deleteMany: vi.fn(async ({ where }: { where: { savedReportId: string; weekKey: string } }) => {
        m.deliveries.delete(`${where.savedReportId}:${where.weekKey}`);
        return { count: 1 };
      }),
    },
  },
}));
vi.mock("@/lib/mailer.js", () => ({ sendQuietMail: m.sendQuietMail }));
vi.mock("@/modules/crm/saved-reports.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/crm/saved-reports.js")>();
  return { ...actual, runReportDefinition: m.runReportDefinition };
});

import { csvCell, toCsv } from "@/lib/csv.js";
import { sendScheduledReports, weekKeyFor } from "./send-scheduled-reports.js";

const definition = { source: "leads", groupBy: ["source", "month"], range: { from: "2026-01-01" }, filters: {} };

function report(over: Record<string, unknown> = {}) {
  return {
    id: "r1",
    name: "Source by month",
    definition,
    userId: "u1",
    user: { email: "ana@example.test", name: "Ana", role: "ADMIN" },
    ...over,
  };
}

/** Mirror the real query: a report already delivered this week comes back with a delivery row. */
function serve(rows: ReturnType<typeof report>[]) {
  m.findMany.mockImplementation(async ({ select }: { select: { deliveries: { where: { weekKey: string } } } }) =>
    rows.map((row) => ({
      ...row,
      deliveries: m.deliveries.has(`${row.id}:${select.deliveries.where.weekKey}`) ? [{ id: "d" }] : [],
    })),
  );
}

// Monday 2026-11-30 10:00 in Dhaka (UTC+6).
const MONDAY = new Date("2026-11-30T04:00:00.000Z");

describe("weekKeyFor", () => {
  it("uses the Monday of the staff-timezone week", () => {
    expect(weekKeyFor(MONDAY)).toBe("2026-11-30");
    expect(weekKeyFor(new Date("2026-12-06T17:00:00.000Z"))).toBe("2026-11-30"); // Sunday 23:00 Dhaka
    expect(weekKeyFor(new Date("2026-12-06T18:30:00.000Z"))).toBe("2026-12-07"); // Monday 00:30 Dhaka
    expect(weekKeyFor(new Date("2026-11-29T20:00:00.000Z"))).toBe("2026-11-30"); // already Monday in Dhaka
  });
});

describe("sendScheduledReports", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.deliveries.clear();
    m.sendQuietMail.mockResolvedValue(true);
    m.runReportDefinition.mockResolvedValue({
      definition,
      columns: ["Lead source", "Month"],
      measures: [
        { key: "count", label: "Leads" },
        { key: "value", label: "Deal value" },
      ],
      rows: [{ keys: ["=cmd", "2026-11"], labels: ["=cmd", "2026-11"], count: 3, value: 900 }],
      totals: { count: 3, value: 900 },
    });
  });

  it("emails the CSV to the creator", async () => {
    serve([report()]);
    const result = await sendScheduledReports(MONDAY);
    expect(result).toMatchObject({ weekKey: "2026-11-30", scheduled: 1, sent: 1, failed: 0 });
    const mail = m.sendQuietMail.mock.calls[0]![0];
    expect(mail).toMatchObject({ to: "ana@example.test", subject: "Weekly report: Source by month" });
    expect(mail.attachments[0].filename).toBe("source-by-month-2026-11-30.csv");
    // A formula-looking source is neutralised in the CSV.
    expect(mail.attachments[0].content).toContain("'=cmd,2026-11,3,900");
    expect(m.runReportDefinition).toHaveBeenCalledWith(definition, { userId: "u1", scope: "all" });
  });

  it("sends one email per schedule per week, however often the job runs", async () => {
    serve([report()]);
    await sendScheduledReports(MONDAY);
    const tuesday = await sendScheduledReports(new Date("2026-12-01T04:00:00.000Z"));
    const sameDayAgain = await sendScheduledReports(MONDAY);
    expect(m.sendQuietMail).toHaveBeenCalledTimes(1);
    expect(tuesday).toMatchObject({ sent: 0, skippedAlreadySent: 1 });
    expect(sameDayAgain).toMatchObject({ sent: 0, skippedAlreadySent: 1 });
    const nextWeek = await sendScheduledReports(new Date("2026-12-07T04:00:00.000Z"));
    expect(nextWeek).toMatchObject({ weekKey: "2026-12-07", sent: 1 });
    expect(m.sendQuietMail).toHaveBeenCalledTimes(2);
  });

  it("does not send twice when two runs race past the first check", async () => {
    // Both runs see no delivery yet; only one wins the claim.
    m.findMany.mockResolvedValue([{ ...report(), deliveries: [] }]);
    const [a, b] = await Promise.all([sendScheduledReports(MONDAY), sendScheduledReports(MONDAY)]);
    expect(a.sent + b.sent).toBe(1);
    expect(m.sendQuietMail).toHaveBeenCalledTimes(1);
  });

  it("releases the week when the email fails, so a later run retries", async () => {
    serve([report()]);
    m.sendQuietMail.mockResolvedValueOnce(false);
    expect(await sendScheduledReports(MONDAY)).toMatchObject({ sent: 0, failed: 1 });
    expect(await sendScheduledReports(new Date("2026-12-01T04:00:00.000Z"))).toMatchObject({ sent: 1 });
  });

  it("skips creators who lost access and definitions that no longer validate", async () => {
    serve([
      report({ id: "staff", user: { email: "s@example.test", name: null, role: "STAFF" } }),
      report({ id: "bad", definition: { source: "leads", groupBy: ["email"], range: {}, filters: {} } }),
    ]);
    const result = await sendScheduledReports(MONDAY);
    expect(result).toMatchObject({ scheduled: 2, sent: 0, skippedNoAccess: 1, skippedInvalid: 1 });
    expect(m.sendQuietMail).not.toHaveBeenCalled();
    expect(m.deliveries.size).toBe(0);
  });
});

describe("csv helper", () => {
  it("quotes and neutralises formulas", () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell(null)).toBe("");
    expect(toCsv([["x", 1], []])).toBe("x,1\r\n\r\n");
  });
});
