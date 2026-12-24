import { describe, expect, it } from "vitest";
import {
  HOME_COUNTRY,
  callingCode,
  lastFour,
  maskedPhone,
  parseE164,
  parseMobile,
} from "@/lib/phone";

// Spec 0004: AC-3 (only mobile numbers of an allowed country get a code) and
// AC-18 (lists and logs show the last 4 digits only).

const MY_ONLY = [HOME_COUNTRY] as const;
const MY_AND_SG = ["MY", "SG"] as const;

describe("parseMobile", () => {
  it("turns +60 and 12 345 6711 into +60123456711 (AC-3)", () => {
    expect(parseMobile("MY", "12 345 6711", MY_ONLY)).toEqual({
      ok: true,
      e164: "+60123456711",
      country: "MY",
    });
  });

  it("accepts a number typed with its leading 0", () => {
    expect(parseMobile("MY", "012-345 6711", MY_ONLY)).toMatchObject({
      ok: true,
      e164: "+60123456711",
    });
  });

  it("ignores spaces around the number", () => {
    expect(parseMobile("MY", "  123456711  ", MY_ONLY)).toMatchObject({
      ok: true,
      e164: "+60123456711",
    });
  });

  it("refuses 91234567 with +60 as not a mobile number (AC-3)", () => {
    expect(parseMobile("MY", "91234567", MY_ONLY)).toEqual({
      ok: false,
      error: "invalid_phone",
    });
  });

  it("refuses a Malaysian fixed line number", () => {
    expect(parseMobile("MY", "3 2123 4567", MY_ONLY)).toEqual({
      ok: false,
      error: "invalid_phone",
    });
  });

  it.each(["", "   ", "abc", "1", "1234567890123456789"])(
    "refuses %j as invalid",
    (typed) => {
      expect(parseMobile("MY", typed, MY_ONLY)).toEqual({
        ok: false,
        error: "invalid_phone",
      });
    },
  );

  it("refuses a country code the phone library does not know", () => {
    expect(parseMobile("ZZ", "123456711", ["ZZ", "MY"])).toEqual({
      ok: false,
      error: "invalid_phone",
    });
  });

  it("refuses a country the club does not allow", () => {
    expect(parseMobile("SG", "8123 4567", MY_ONLY)).toEqual({
      ok: false,
      error: "country_not_allowed",
    });
  });

  it("accepts a Singapore mobile once the club allows SG", () => {
    expect(parseMobile("SG", "8123 4567", MY_AND_SG)).toEqual({
      ok: true,
      e164: "+6581234567",
      country: "SG",
    });
  });

  it("judges a number typed with another country's + code by that country", () => {
    expect(parseMobile("MY", "+65 8123 4567", MY_ONLY)).toEqual({
      ok: false,
      error: "country_not_allowed",
    });
  });

  it("accepts a +65 number typed under MY when SG is allowed", () => {
    expect(parseMobile("MY", "+65 8123 4567", MY_AND_SG)).toEqual({
      ok: true,
      e164: "+6581234567",
      country: "SG",
    });
  });
});

describe("parseE164", () => {
  it("accepts a full Malaysian mobile", () => {
    expect(parseE164("+60123456711", MY_ONLY)).toEqual({
      ok: true,
      e164: "+60123456711",
      country: "MY",
    });
  });

  it("refuses a +65 number while the list is {MY}", () => {
    expect(parseE164("+6581234567", MY_ONLY)).toEqual({
      ok: false,
      error: "country_not_allowed",
    });
  });

  it.each(["", "60123456711", "+", "not a phone"])(
    "refuses %j, which names no country",
    (phone) => {
      expect(parseE164(phone, MY_ONLY)).toEqual({
        ok: false,
        error: "invalid_phone",
      });
    },
  );
});

describe("callingCode", () => {
  it("gives +60 for Malaysia and +65 for Singapore", () => {
    expect(callingCode("MY")).toBe("+60");
    expect(callingCode("SG")).toBe("+65");
  });

  it("gives an empty string for an unknown country", () => {
    expect(callingCode("ZZ")).toBe("");
  });
});

describe("lastFour and maskedPhone (AC-18)", () => {
  it("keeps only the last 4 digits", () => {
    expect(lastFour("+60123456701")).toBe("6701");
  });

  it("ignores spaces and signs when picking the last 4", () => {
    expect(lastFour("+60 12-345 67 01")).toBe("6701");
  });

  it("shows a phone as its calling code and last 4 digits", () => {
    const shown = maskedPhone("+60123456701");

    expect(shown).toBe("+60 •••• 6701");
    expect(shown).not.toContain("12345");
  });

  it("drops the calling code when the phone cannot be read", () => {
    expect(maskedPhone("6701")).toBe("•••• 6701");
  });
});
