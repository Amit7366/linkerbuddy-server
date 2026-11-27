import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  findMany,
  queryRaw,
  expenseCreate,
  ruleUpdate,
  categoryFindUnique,
  methodFindUnique,
  recordAudit,
  getCompanySettings,
  transaction,
  notifyExpensePending,
} = vi.hoisted(() => ({
  findMany: vi.fn(),
  queryRaw: vi.fn(),
  expenseCreate: vi.fn(),
  ruleUpdate: vi.fn(),
  categoryFindUnique: vi.fn(),
  methodFindUnique: vi.fn(),
  recordAudit: vi.fn(),
  getCompanySettings: vi.fn(),
  transaction: vi.fn(),
  notifyExpensePending: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    recurringRule: { findMany },
    $transaction: transaction,
  },
}));

vi.mock("@/modules/crm/company-settings.js", () => ({ getCompanySettings }));
vi.mock("@/lib/audit.js", () => ({ recordAudit }));
vi.mock("@/modules/crm/notifications.js", () => ({ notifyExpensePending }));

import { createRecurringExpenses } from "./create-recurring-expenses.js";

describe("createRecurringExpenses", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCompanySettings.mockResolvedValue({ timezone: "Asia/Dhaka", currency: "usd" });
    transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $queryRaw: queryRaw,
        expense: { create: expenseCreate },
        recurringRule: { update: ruleUpdate },
        expenseCategory: { findUnique: categoryFindUnique },
        paymentMethod: { findUnique: methodFindUnique },
      }),
    );
    categoryFindUnique.mockResolvedValue({ id: "cat-1", active: true, name: "Software" });
    expenseCreate.mockResolvedValue({ id: "exp-1", vendorName: "AWS", amountCents: 2500, taxCents: 0 });
    notifyExpensePending.mockResolvedValue({ count: 1 });
    ruleUpdate.mockResolvedValue({});
    recordAudit.mockResolvedValue(undefined);
  });

  it("creates one pending expense and advances nextRunOn", async () => {
    findMany.mockResolvedValue([{ id: "rule-1" }]);
    queryRaw.mockResolvedValue([
      {
        id: "rule-1",
        nextRunOn: new Date("2026-11-01T00:00:00.000Z"),
        active: true,
        template: {
          categoryId: "cat-1",
          vendorName: "AWS",
          amountCents: 2500,
          taxCents: 0,
          paymentMethodId: null,
          companyId: null,
          orderId: null,
          notes: null,
        },
      },
    ]);

    const first = await createRecurringExpenses(new Date("2026-11-24T12:00:00.000Z"));
    expect(first.created).toBe(1);
    expect(expenseCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        vendorName: "AWS",
        amountCents: 2500,
        status: "PENDING",
        expenseDate: new Date("2026-11-01T00:00:00.000Z"),
      }),
      select: { id: true, vendorName: true, amountCents: true, taxCents: true },
    });
    expect(notifyExpensePending).toHaveBeenCalledTimes(1);
    expect(notifyExpensePending).toHaveBeenCalledWith(expect.anything(), {
      createdById: null,
      vendorName: "AWS",
      categoryName: "Software",
      amountLabel: "$25.00",
    });
    expect(ruleUpdate).toHaveBeenCalledWith({
      where: { id: "rule-1" },
      data: { nextRunOn: new Date("2026-12-01T00:00:00.000Z") },
    });

    // Second pass same day: rule no longer due.
    findMany.mockResolvedValue([]);
    const second = await createRecurringExpenses(new Date("2026-11-24T18:00:00.000Z"));
    expect(second.due).toBe(0);
    expect(second.created).toBe(0);
    expect(expenseCreate).toHaveBeenCalledTimes(1);
  });

  it("skips a rule that was already advanced by a concurrent run", async () => {
    findMany.mockResolvedValue([{ id: "rule-1" }]);
    queryRaw.mockResolvedValue([
      {
        id: "rule-1",
        nextRunOn: new Date("2026-12-01T00:00:00.000Z"),
        active: true,
        template: {
          categoryId: "cat-1",
          vendorName: "AWS",
          amountCents: 2500,
          taxCents: 0,
        },
      },
    ]);

    const result = await createRecurringExpenses(new Date("2026-11-24T12:00:00.000Z"));
    expect(result.skipped).toBe(1);
    expect(result.created).toBe(0);
    expect(expenseCreate).not.toHaveBeenCalled();
  });
});
