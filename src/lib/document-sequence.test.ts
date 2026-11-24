import type { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { allocateNumber } from "./document-sequence.js";

type SequenceRow = {
  prefix: string;
  nextNumber: number;
  padding: number;
};

function sequenceClient(initial?: SequenceRow) {
  let row = initial ? { ...initial } : undefined;
  const tx = {
    async $queryRaw() {
      return row ? [{ ...row }] : [];
    },
    async $executeRaw(strings: TemplateStringsArray) {
      const sql = strings.join("");
      if (sql.includes("INSERT INTO")) {
        row ??= { prefix: "QT", nextNumber: 1, padding: 3 };
        return 1;
      }
      if (sql.includes("UPDATE") && row) {
        row = { ...row, nextNumber: row.nextNumber + 1 };
        return 1;
      }
      return 0;
    },
  };
  return {
    tx: tx as unknown as Prisma.TransactionClient,
    nextNumber: () => row?.nextNumber,
  };
}

describe("allocateNumber", () => {
  const year = new Date().getFullYear();

  it("issues the stored number and the next call gets a different one", async () => {
    const db = sequenceClient({ prefix: "QT", nextNumber: 7, padding: 3 });

    await expect(allocateNumber(db.tx, "quote")).resolves.toBe(`QT-${year}-007`);
    await expect(allocateNumber(db.tx, "quote")).resolves.toBe(`QT-${year}-008`);
    expect(db.nextNumber()).toBe(9);
  });

  it("seeds a missing quote counter before issuing QT-year-001", async () => {
    const db = sequenceClient();

    await expect(allocateNumber(db.tx, "quote")).resolves.toBe(`QT-${year}-001`);
    expect(db.nextNumber()).toBe(2);
  });

  it("issues receipt numbers from the receipt sequence", async () => {
    const db = sequenceClient({ prefix: "RCP", nextNumber: 1, padding: 3 });

    await expect(allocateNumber(db.tx, "receipt")).resolves.toBe(`RCP-${year}-001`);
    await expect(allocateNumber(db.tx, "receipt")).resolves.toBe(`RCP-${year}-002`);
  });
});
