import { describe, expect, it } from "vitest";
import {
  MAX_PRICE_SEN,
  formatMoney,
  ringgitToSen,
  senToRinggitText,
} from "@/lib/money";

// Spec 0005, money rows: ringgit typed in the game form, exact to the sen.
describe("ringgitToSen", () => {
  it.each([
    ["15", 1500],
    ["12.5", 1250],
    ["12.50", 1250],
    ["0", 0],
    ["0.05", 5],
    [" 15 ", 1500],
    ["9999.99", 999_999],
  ] as const)("turns %s into %i sen", (text, sen) => {
    expect(ringgitToSen(text)).toEqual({ ok: true, sen });
  });

  it("parses 0.29 exactly, with no floating point error", () => {
    expect(ringgitToSen("0.29")).toEqual({ ok: true, sen: 29 });
    expect(ringgitToSen("1.15")).toEqual({ ok: true, sen: 115 });
  });

  it.each(["", "RM15", "15.555", "10000", "1,000", "-5", ".5", "15.", "1e3"])(
    "refuses %j",
    (text) => {
      expect(ringgitToSen(text)).toEqual({ ok: false, error: "invalid_input" });
    },
  );

  it("never goes above the most a price can be", () => {
    const top = ringgitToSen("9999.99");
    expect(top.ok && top.sen).toBe(MAX_PRICE_SEN);
  });
});

describe("senToRinggitText", () => {
  it("writes whole ringgit with no decimals and sen with two", () => {
    expect(senToRinggitText(1500)).toBe("15");
    expect(senToRinggitText(1550)).toBe("15.50");
    expect(senToRinggitText(1505)).toBe("15.05");
    expect(senToRinggitText(0)).toBe("0");
  });

  it("is the reverse of ringgitToSen", () => {
    for (const sen of [0, 5, 99, 100, 1250, 999_999]) {
      expect(ringgitToSen(senToRinggitText(sen))).toEqual({ ok: true, sen });
    }
  });

  it("refuses an amount that is not whole sen of zero or more", () => {
    expect(() => senToRinggitText(-1)).toThrow();
    expect(() => senToRinggitText(10.5)).toThrow();
  });
});

describe("formatMoney", () => {
  // Intl puts a no break space (\u00a0) between the symbol and the amount.
  it("shows sen as ringgit with the RM symbol", () => {
    expect(formatMoney(1500, "MYR")).toBe("RM\u00a015.00");
    expect(formatMoney(5, "MYR")).toBe("RM\u00a00.05");
    expect(formatMoney(0, "MYR")).toBe("RM\u00a00.00");
    expect(formatMoney(1500, "MYR", "en")).toBe("RM\u00a015.00");
  });

  it("keeps a locale that already names a region, and other currencies as they are", () => {
    expect(formatMoney(1500, "MYR", "en-GB")).toBe("MYR\u00a015.00");
    expect(formatMoney(1500, "USD")).toBe("$15.00");
  });

  it("shows money owed as a negative amount", () => {
    expect(formatMoney(-2050, "MYR")).toBe("-RM\u00a020.50");
  });

  it("refuses an amount that is not a whole number of sen", () => {
    expect(() => formatMoney(10.5, "MYR")).toThrow();
    expect(() => formatMoney(Number.NaN, "MYR")).toThrow();
  });
});
