import { describe, expect, it } from "vitest";
import {
  CANCEL_HOURS,
  LATE_PERCENT,
  MARK_WINDOW_MS,
  answerHandoverSchema,
  cancelSettingsSchema,
  inMarkWindow,
  letOffSchema,
  markNoShowSchema,
  recordPageSchema,
  stopGameSchema,
  suggestedStopPriceSen,
} from "@/features/cancellations/schemas";

// Spec 0011: the checks the cancellations screens run before a write, and
// the two pure helpers the owner's game page uses (the 7 day window and the
// stop price the box starts with). Postgres checks every rule again.

const ID = "00000000-0000-4000-8000-000000000001";
const KICKOFF = "2027-01-10T13:00:00.000Z";
const MINUTE = 60_000;

/** The moment this many minutes after kickoff. */
function after(minutes: number): Date {
  return new Date(new Date(KICKOFF).getTime() + minutes * MINUTE);
}

describe("cancelSettingsSchema (AC-1, AC-5, AC-32)", () => {
  const settings = {
    cancelHours: 24,
    lateRule: "free_if_refilled",
    latePartPercent: 50,
    handOverOn: false,
  };

  it("takes every late rule with hours and a percent in range", () => {
    for (const lateRule of ["free_if_refilled", "full", "part"]) {
      expect(
        cancelSettingsSchema.safeParse({ ...settings, lateRule }).success,
      ).toBe(true);
    }
  });

  it("takes 0 hours (free until kickoff) and the 168 hour top", () => {
    for (const cancelHours of [CANCEL_HOURS.min, CANCEL_HOURS.max]) {
      expect(
        cancelSettingsSchema.safeParse({ ...settings, cancelHours }).success,
      ).toBe(true);
    }
  });

  it("refuses hours below 0, above 168 or not whole", () => {
    for (const cancelHours of [-1, 169, 12.5]) {
      expect(
        cancelSettingsSchema.safeParse({ ...settings, cancelHours }).success,
      ).toBe(false);
    }
  });

  it("takes a percent of 1 to 99 and refuses 0, 100 and fractions", () => {
    expect(
      cancelSettingsSchema.safeParse({
        ...settings,
        latePartPercent: LATE_PERCENT.min,
      }).success,
    ).toBe(true);
    expect(
      cancelSettingsSchema.safeParse({
        ...settings,
        latePartPercent: LATE_PERCENT.max,
      }).success,
    ).toBe(true);
    for (const latePartPercent of [0, 100, 33.3]) {
      expect(
        cancelSettingsSchema.safeParse({ ...settings, latePartPercent })
          .success,
      ).toBe(false);
    }
  });

  it("refuses a rule it does not know", () => {
    expect(
      cancelSettingsSchema.safeParse({ ...settings, lateRule: "half" }).success,
    ).toBe(false);
  });
});

describe("letOffSchema (AC-12)", () => {
  const base = { requestId: ID, gameId: ID, bookingId: ID };

  it("trims the reason before keeping it", () => {
    const parsed = letOffSchema.parse({ ...base, reason: "  Rain  " });
    expect(parsed.reason).toBe("Rain");
  });

  it("refuses a reason that is only spaces", () => {
    expect(letOffSchema.safeParse({ ...base, reason: "   " }).success).toBe(
      false,
    );
  });

  it("takes 200 characters and refuses 201", () => {
    expect(
      letOffSchema.safeParse({ ...base, reason: "a".repeat(200) }).success,
    ).toBe(true);
    expect(
      letOffSchema.safeParse({ ...base, reason: "a".repeat(201) }).success,
    ).toBe(false);
  });
});

describe("stopGameSchema (AC-16)", () => {
  const base = { requestId: ID, gameId: ID, version: 3 };

  it("takes a price of 0", () => {
    expect(stopGameSchema.safeParse({ ...base, priceSen: 0 }).success).toBe(
      true,
    );
  });

  it("refuses a minus price, a fraction of a sen and a minus version", () => {
    expect(stopGameSchema.safeParse({ ...base, priceSen: -10 }).success).toBe(
      false,
    );
    expect(stopGameSchema.safeParse({ ...base, priceSen: 5.5 }).success).toBe(
      false,
    );
    expect(
      stopGameSchema.safeParse({ ...base, version: -1, priceSen: 500 }).success,
    ).toBe(false);
  });
});

describe("the id checks", () => {
  it("refuses a booking id that is not a uuid", () => {
    expect(
      markNoShowSchema.safeParse({
        requestId: ID,
        gameId: ID,
        bookingId: "booking-1",
        stillOwes: true,
      }).success,
    ).toBe(false);
  });

  it("needs a yes or no answer to an offer (AC-26)", () => {
    expect(
      answerHandoverSchema.safeParse({
        requestId: ID,
        gameId: ID,
        handoverId: ID,
      }).success,
    ).toBe(false);
  });

  it("takes record pages from 0 to 1000 only", () => {
    expect(recordPageSchema.safeParse(0).success).toBe(true);
    expect(recordPageSchema.safeParse(1000).success).toBe(true);
    expect(recordPageSchema.safeParse(-1).success).toBe(false);
    expect(recordPageSchema.safeParse(1001).success).toBe(false);
  });
});

describe("inMarkWindow (AC-10, AC-16)", () => {
  it("is closed before kickoff", () => {
    expect(inMarkWindow(KICKOFF, after(-1))).toBe(false);
  });

  it("opens at kickoff itself", () => {
    expect(inMarkWindow(KICKOFF, after(0))).toBe(true);
  });

  it("is still open a minute before the 7 days end", () => {
    expect(inMarkWindow(KICKOFF, after(MARK_WINDOW_MS / MINUTE - 1))).toBe(
      true,
    );
  });

  it("closes when the 7 days end", () => {
    expect(inMarkWindow(KICKOFF, after(MARK_WINDOW_MS / MINUTE))).toBe(false);
  });
});

describe("suggestedStopPriceSen (AC-16)", () => {
  it("starts at the share of time played: half of RM 15 is RM 7.50", () => {
    expect(suggestedStopPriceSen(1500, KICKOFF, 90, after(45))).toBe(750);
  });

  it("rounds to the nearest 10 sen", () => {
    // A third of RM 15.50 is 516.67 sen, so the box starts at RM 5.20.
    expect(suggestedStopPriceSen(1550, KICKOFF, 90, after(30))).toBe(520);
  });

  it("gives 0 at kickoff and before it", () => {
    expect(suggestedStopPriceSen(1500, KICKOFF, 90, after(0))).toBe(0);
    expect(suggestedStopPriceSen(1500, KICKOFF, 90, after(-20))).toBe(0);
  });

  it("starts empty once the game's end time has passed", () => {
    expect(suggestedStopPriceSen(1500, KICKOFF, 90, after(90))).toBeUndefined();
    expect(
      suggestedStopPriceSen(1500, KICKOFF, 90, after(600)),
    ).toBeUndefined();
  });

  it("starts empty for a game with no length", () => {
    expect(suggestedStopPriceSen(1500, KICKOFF, 0, after(5))).toBeUndefined();
  });

  it("never goes above the game price", () => {
    // 89.99 of 90 minutes rounds up to the full price, never past it.
    expect(suggestedStopPriceSen(1500, KICKOFF, 90, after(89.99))).toBe(1500);
  });

  it("gives 0 for a free game", () => {
    expect(suggestedStopPriceSen(0, KICKOFF, 90, after(45))).toBe(0);
  });
});
