import { describe, expect, it } from "vitest";
import { addOneMonthKey } from "./calendar-date.js";

describe("addOneMonthKey", () => {
  it("advances into the next month and year", () => {
    expect(addOneMonthKey("2026-11-24")).toBe("2026-12-24");
    expect(addOneMonthKey("2026-12-15")).toBe("2027-01-15");
  });

  it("clamps end-of-month days", () => {
    expect(addOneMonthKey("2026-01-31")).toBe("2026-02-28");
    expect(addOneMonthKey("2024-01-31")).toBe("2024-02-29");
  });
});
