import { describe, expect, it } from "vitest";
import {
  MAX_SLOT,
  addPlayerSchema,
  bookSpotSchema,
  moveBookingSchema,
  moveSpotSchema,
  spotFromAddress,
} from "@/features/booking/schemas";

// Spec 0006: the Zod checks every booking Server Action runs first, and the
// spot kept in the address after sign in (AC-10).

const REQUEST_ID = "00000000-0000-4000-8000-000000000001";
const GAME_ID = "00000000-0000-4000-8000-0000000000b1";
const PERSON_ID = "00000000-0000-4000-8000-0000000000c1";

describe("bookSpotSchema (AC-2, AC-3)", () => {
  it("accepts a slot, or no slot so Postgres picks one", () => {
    const base = { requestId: REQUEST_ID, gameId: GAME_ID };

    expect(bookSpotSchema.safeParse({ ...base, slotNo: 5 }).success).toBe(true);
    expect(bookSpotSchema.safeParse(base).success).toBe(true);
  });

  it.each([0, -1, MAX_SLOT + 1, 2.5])("refuses slot %s", (slotNo) => {
    expect(
      bookSpotSchema.safeParse({
        requestId: REQUEST_ID,
        gameId: GAME_ID,
        slotNo,
      }).success,
    ).toBe(false);
  });

  it("accepts the highest slot an 11 a side game can have", () => {
    expect(
      bookSpotSchema.safeParse({
        requestId: REQUEST_ID,
        gameId: GAME_ID,
        slotNo: MAX_SLOT,
      }).success,
    ).toBe(true);
  });

  it("refuses an id that is not a uuid", () => {
    expect(
      bookSpotSchema.safeParse({ requestId: "x", gameId: GAME_ID }).success,
    ).toBe(false);
    expect(
      bookSpotSchema.safeParse({ requestId: REQUEST_ID, gameId: "g1" }).success,
    ).toBe(false);
  });
});

describe("moveSpotSchema (AC-5)", () => {
  it("needs a slot to move to", () => {
    expect(
      moveSpotSchema.safeParse({ requestId: REQUEST_ID, gameId: GAME_ID })
        .success,
    ).toBe(false);
  });
});

describe("addPlayerSchema (AC-13)", () => {
  const base = { requestId: REQUEST_ID, gameId: GAME_ID, slotNo: 3 };

  it("accepts a club player picked from the list", () => {
    expect(
      addPlayerSchema.safeParse({ ...base, personId: PERSON_ID }).success,
    ).toBe(true);
  });

  it("accepts a walk up name with or without a phone", () => {
    expect(
      addPlayerSchema.safeParse({ ...base, walkUpName: "Ali" }).success,
    ).toBe(true);
    expect(
      addPlayerSchema.safeParse({
        ...base,
        walkUpName: "Ali",
        phone: { country: "MY", nationalNumber: "123456789" },
      }).success,
    ).toBe(true);
  });

  it("trims the walk up name", () => {
    const parsed = addPlayerSchema.parse({ ...base, walkUpName: "  Ali  " });

    expect(parsed.walkUpName).toBe("Ali");
  });

  it("refuses both a player and a walk up name, and neither", () => {
    expect(
      addPlayerSchema.safeParse({
        ...base,
        personId: PERSON_ID,
        walkUpName: "Ali",
      }).success,
    ).toBe(false);
    expect(addPlayerSchema.safeParse(base).success).toBe(false);
  });

  it("refuses a phone with a picked player, since the phone is for walk ups", () => {
    expect(
      addPlayerSchema.safeParse({
        ...base,
        personId: PERSON_ID,
        phone: { country: "MY", nationalNumber: "123456789" },
      }).success,
    ).toBe(false);
  });

  it("refuses a name that is blank after trimming or over 40 letters", () => {
    expect(
      addPlayerSchema.safeParse({ ...base, walkUpName: "   " }).success,
    ).toBe(false);
    expect(
      addPlayerSchema.safeParse({ ...base, walkUpName: "x".repeat(41) })
        .success,
    ).toBe(false);
    expect(
      addPlayerSchema.safeParse({ ...base, walkUpName: "x".repeat(40) })
        .success,
    ).toBe(true);
  });

  it("refuses a country that is not two capital letters", () => {
    expect(
      addPlayerSchema.safeParse({
        ...base,
        walkUpName: "Ali",
        phone: { country: "my", nationalNumber: "123456789" },
      }).success,
    ).toBe(false);
  });
});

describe("moveBookingSchema (AC-14)", () => {
  it("takes an optional holder for a swap", () => {
    const base = {
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      bookingId: PERSON_ID,
      slotNo: 4,
    };

    expect(moveBookingSchema.safeParse(base).success).toBe(true);
    expect(
      moveBookingSchema.safeParse({ ...base, expectedHolderBookingId: GAME_ID })
        .success,
    ).toBe(true);
    expect(
      moveBookingSchema.safeParse({ ...base, expectedHolderBookingId: "b" })
        .success,
    ).toBe(false);
  });
});

describe("spotFromAddress (AC-10)", () => {
  it("keeps a whole slot from 1 to the game's limit", () => {
    expect(spotFromAddress("5", 14)).toBe(5);
    expect(spotFromAddress("1", 14)).toBe(1);
    expect(spotFromAddress("14", 14)).toBe(14);
  });

  it.each([
    ["0", "zero"],
    ["abc", "letters"],
    ["15", "above the limit"],
    ["-3", "a minus sign"],
    ["05", "a leading zero"],
    ["2.5", "a decimal"],
    [" 5", "a space"],
    ["", "nothing"],
  ])("ignores %j (%s)", (value) => {
    expect(spotFromAddress(value, 14)).toBeUndefined();
  });

  it("ignores a missing value and a repeated parameter", () => {
    expect(spotFromAddress(undefined, 14)).toBeUndefined();
    expect(spotFromAddress(["5", "6"], 14)).toBeUndefined();
  });

  it("ignores a number too long to be a slot", () => {
    expect(spotFromAddress("9".repeat(30), 14)).toBeUndefined();
  });
});
