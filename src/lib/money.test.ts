import { describe, expect, it } from "vitest";
import { AppError } from "@/utils/appError.js";
import { assertCents, parseMoneyToCents } from "./money.js";

describe("parseMoneyToCents", () => {
  it("turns a dollar string into integer cents", () => {
    expect(parseMoneyToCents("10")).toBe(1000);
    expect(parseMoneyToCents("10.2")).toBe(1020);
    expect(parseMoneyToCents("10.99")).toBe(1099);
    expect(parseMoneyToCents(" 0.05 ")).toBe(5);
  });

  it("rejects a third decimal place and non-amounts", () => {
    expect(() => parseMoneyToCents("10.999")).toThrow(AppError);
    expect(() => parseMoneyToCents("10.2.1")).toThrow(/two decimal places/);
    expect(() => parseMoneyToCents("")).toThrow(AppError);
    expect(() => parseMoneyToCents("-1.00")).toThrow(AppError);
  });
});

describe("assertCents", () => {
  it("accepts a non-negative integer and rejects anything else", () => {
    expect(assertCents(0)).toBe(0);
    expect(() => assertCents(10.5)).toThrow(/whole number of cents/);
    expect(() => assertCents(-1)).toThrow(AppError);
  });
});
