import { describe, expect, it } from "vitest";
import {
  FORM_ORDER,
  addFieldSchema,
  checkGameForm,
  gameIdSchema,
  updateGameSchema,
  type GameFormValues,
} from "@/features/games/schemas";
import { START_TIMES } from "@/lib/game-time";

// Spec 0005: the game form check that runs in the form and again in the
// Server Action (AC-3), and its turn into database units.

const FIELD_ID = "00000000-0000-4000-8000-0000000000f1";

const VALID: GameFormValues = {
  name: "",
  fieldId: FIELD_ID,
  localDate: "2027-01-10",
  localStart: "21:00",
  durationMinutes: 90,
  playersPerSide: 7,
  formation: "2-3-1",
  playerLimit: 14,
  price: "15",
  fieldCost: "",
  positionsMatter: true,
  keepersOpenHours: 24,
  repeatWeekly: false,
  paymentTiming: "later",
  holdMinutes: 60,
  cancelHours: 24,
};

function errorsOf(changes: Partial<GameFormValues>) {
  const result = checkGameForm({ ...VALID, ...changes });
  return result.ok ? {} : result.errors;
}

describe("checkGameForm: a valid form", () => {
  it("turns ringgit into sen and an empty name and field cost into not set", () => {
    const result = checkGameForm(VALID);

    expect(result).toEqual({
      ok: true,
      details: {
        name: undefined,
        fieldId: FIELD_ID,
        localDate: "2027-01-10",
        localStart: "21:00",
        durationMinutes: 90,
        playersPerSide: 7,
        formation: "2-3-1",
        playerLimit: 14,
        priceSen: 1500,
        fieldCostSen: undefined,
        positionsMatter: true,
        keepersOpenHours: 24,
        repeatWeekly: false,
        paymentTiming: "later",
        holdMinutes: undefined,
        cancelHours: 24,
      },
    });
  });

  it("trims the typed name", () => {
    const result = checkGameForm({ ...VALID, name: "  Friday futsal  " });
    expect(result.ok && result.details.name).toBe("Friday futsal");
  });

  it("keeps a field cost of 0 as 0, not as empty (money rows)", () => {
    const result = checkGameForm({ ...VALID, fieldCost: "0" });
    expect(result.ok && result.details.fieldCostSen).toBe(0);
  });

  it("accepts 12.5 as 1250 sen and 0 as a free game (AC-3)", () => {
    const half = checkGameForm({ ...VALID, price: "12.5" });
    const free = checkGameForm({ ...VALID, price: "0" });
    expect(half.ok && half.details.priceSen).toBe(1250);
    expect(free.ok && free.details.priceSen).toBe(0);
  });

  it("accepts every start the form offers", () => {
    for (const localStart of START_TIMES) {
      expect(checkGameForm({ ...VALID, localStart }).ok).toBe(true);
    }
  });

  it("accepts every spot count from 2n to 3n, bench included (AC-2)", () => {
    for (const playerLimit of [22, 24, 33]) {
      expect(
        checkGameForm({
          ...VALID,
          playersPerSide: 11,
          formation: "4-4-2",
          playerLimit,
        }).ok,
      ).toBe(true);
    }
  });
});

describe("checkGameForm: refusals (AC-3)", () => {
  it("asks for date, start and price when they are empty", () => {
    expect(errorsOf({ localDate: "", localStart: "", price: "" })).toEqual({
      localDate: { key: "gameForm.err.required" },
      localStart: { key: "gameForm.err.required" },
      price: { key: "gameForm.err.required" },
    });
  });

  it("asks for a field when none is picked", () => {
    expect(errorsOf({ fieldId: "" }).fieldId).toEqual({
      key: "gameForm.err.required",
    });
  });

  it.each(["2027-02-30", "2027-1-5", "10/01/2027"])(
    "refuses the date %s",
    (localDate) => {
      expect(errorsOf({ localDate }).localDate).toEqual({
        key: "errors.invalid_input",
      });
    },
  );

  it.each(["21:10", "05:45", "24:00", "9:00"])(
    "refuses the start %s, off the quarter hour or outside 6:00 to 23:45",
    (localStart) => {
      expect(errorsOf({ localStart }).localStart).toEqual({
        key: "gameForm.err.startStep",
      });
    },
  );

  it("refuses a length that is not 60, 90 or 120", () => {
    expect(errorsOf({ durationMinutes: 100 }).durationMinutes).toEqual({
      key: "errors.invalid_input",
    });
  });

  it("refuses a players per side the club does not play", () => {
    expect(errorsOf({ playersPerSide: 10 }).playersPerSide).toEqual({
      key: "errors.invalid_input",
    });
  });

  it("refuses a formation that does not fit the format", () => {
    expect(errorsOf({ formation: "4-4-2" }).formation).toEqual({
      key: "errors.invalid_formation",
    });
  });

  it.each([13, 22, 14.5])(
    "refuses %s spots for 7 a side and names the range",
    (playerLimit) => {
      expect(errorsOf({ playerLimit }).playerLimit).toEqual({
        key: "gameForm.err.spotRange",
        values: { min: 14, max: 21 },
      });
    },
  );

  it("names 22 to 33 for 34 spots at 11 a side", () => {
    expect(
      errorsOf({ playersPerSide: 11, formation: "4-4-2", playerLimit: 34 })
        .playerLimit,
    ).toEqual({ key: "gameForm.err.spotRange", values: { min: 22, max: 33 } });
  });

  it.each(["RM15", "15.555", "10000", "1,000", "-5", "abc"])(
    "refuses the price %s with the amount message",
    (price) => {
      expect(errorsOf({ price }).price).toEqual({
        key: "gameForm.err.maxMoney",
      });
    },
  );

  it("refuses a field cost that is not an amount", () => {
    expect(errorsOf({ fieldCost: "lots" }).fieldCost).toEqual({
      key: "gameForm.err.maxMoney",
    });
  });

  it("allows a 60 letter name and refuses 61", () => {
    expect(errorsOf({ name: "a".repeat(60) }).name).toBeUndefined();
    expect(errorsOf({ name: "a".repeat(61) }).name).toEqual({
      key: "gameForm.err.nameLong",
    });
  });

  it("refuses something that is not a form at all", () => {
    expect(checkGameForm(undefined).ok).toBe(false);
    expect(checkGameForm({ ...VALID, playersPerSide: "7" }).ok).toBe(false);
  });
});

describe("FORM_ORDER (AC-16)", () => {
  it("focuses errors top to bottom in the form's order", () => {
    expect(FORM_ORDER).toEqual([
      "name",
      "fieldId",
      "localDate",
      "localStart",
      "durationMinutes",
      "playersPerSide",
      "formation",
      "playerLimit",
      "price",
      "fieldCost",
      "keepersOpenHours",
      "holdMinutes",
      "cancelHours",
    ]);
  });
});

describe("addFieldSchema (AC-5)", () => {
  const field = {
    requestId: "00000000-0000-4000-8000-000000000001",
    name: "Seed field 2",
    address: "",
    mapUrl: "",
  };

  it("accepts a field with no address and no map link", () => {
    expect(addFieldSchema.safeParse(field).success).toBe(true);
  });

  it("accepts an https map link and trims the name", () => {
    const parsed = addFieldSchema.safeParse({
      ...field,
      name: "  Futsal Arena  ",
      mapUrl: "https://maps.example.com/x",
    });
    expect(parsed.success && parsed.data.name).toBe("Futsal Arena");
  });

  it.each(["http://x", "maps.example.com", "https://has space"])(
    "refuses the map link %s",
    (mapUrl) => {
      expect(addFieldSchema.safeParse({ ...field, mapUrl }).success).toBe(
        false,
      );
    },
  );

  it("refuses an empty or 61 letter name", () => {
    expect(addFieldSchema.safeParse({ ...field, name: "   " }).success).toBe(
      false,
    );
    expect(
      addFieldSchema.safeParse({ ...field, name: "a".repeat(61) }).success,
    ).toBe(false);
  });
});

describe("gameIdSchema (AC-13)", () => {
  it("accepts a uuid and refuses anything else before a read", () => {
    expect(gameIdSchema.safeParse(FIELD_ID).success).toBe(true);
    expect(gameIdSchema.safeParse("not-an-id").success).toBe(false);
    expect(gameIdSchema.safeParse("").success).toBe(false);
  });
});

describe("updateGameSchema", () => {
  const update = {
    requestId: "00000000-0000-4000-8000-000000000001",
    gameId: FIELD_ID,
    expectedVersion: 1,
    applyTo: "this",
    form: VALID,
  };

  it("accepts this game or the series", () => {
    expect(updateGameSchema.safeParse(update).success).toBe(true);
    expect(
      updateGameSchema.safeParse({ ...update, applyTo: "series" }).success,
    ).toBe(true);
  });

  it("refuses another apply to and a version below 1", () => {
    expect(
      updateGameSchema.safeParse({ ...update, applyTo: "all" }).success,
    ).toBe(false);
    expect(
      updateGameSchema.safeParse({ ...update, expectedVersion: 0 }).success,
    ).toBe(false);
  });
});
