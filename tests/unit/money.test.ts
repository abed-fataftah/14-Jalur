import { describe, expect, it } from "vitest";
import { formatMoney } from "@/lib/money";

describe("formatMoney", () => {
  // Intl puts a no break space (\u00a0) between the code and the amount.
  it("shows sen as ringgit", () => {
    expect(formatMoney(1500, "MYR")).toBe("MYR\u00a015.00");
    expect(formatMoney(5, "MYR")).toBe("MYR\u00a00.05");
    expect(formatMoney(0, "MYR")).toBe("MYR\u00a00.00");
  });

  it("shows money owed as a negative amount", () => {
    expect(formatMoney(-2050, "MYR")).toBe("-MYR\u00a020.50");
  });

  it("refuses an amount that is not a whole number of sen", () => {
    expect(() => formatMoney(10.5, "MYR")).toThrow();
    expect(() => formatMoney(Number.NaN, "MYR")).toThrow();
  });
});
