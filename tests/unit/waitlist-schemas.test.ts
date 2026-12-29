import { describe, expect, it } from "vitest";
import {
  OFFER_MINUTES,
  RUSH_HOURS,
  addWaitingSchema,
  waitlistSettingsSchema,
} from "@/features/waitlist/schemas";

// Spec 0010: the Zod checks the waitlist Server Actions run first.

const base = {
  requestId: "00000000-0000-4000-8000-000000000001",
  gameId: "00000000-0000-4000-8000-0000000000b1",
};
const personId = "00000000-0000-4000-8000-0000000000c1";
const phone = { country: "MY", nationalNumber: "123456789" };

describe("addWaitingSchema (AC-19)", () => {
  it.each([
    ["a person", { personId }],
    ["a walk up", { walkUpName: "Ali" }],
    ["a walk up with a phone", { walkUpName: "Ali", phone }],
    ["a 40 letter name", { walkUpName: "a".repeat(40) }],
  ])("accepts %s", (_, who) => {
    expect(addWaitingSchema.safeParse({ ...base, ...who }).success).toBe(true);
  });

  it.each([
    ["nobody", {}],
    ["both a person and a name", { personId, walkUpName: "Ali" }],
    ["a phone for a person who is already known", { personId, phone }],
    ["a name of only spaces", { walkUpName: "   " }],
    ["a 41 letter name", { walkUpName: "a".repeat(41) }],
  ])("refuses %s", (_, who) => {
    expect(addWaitingSchema.safeParse({ ...base, ...who }).success).toBe(false);
  });
});

describe("waitlistSettingsSchema (AC-25)", () => {
  const ok = (offerMinutes: number, rushHours: number) =>
    waitlistSettingsSchema.safeParse({ offerMinutes, rushHours }).success;

  it("accepts the limits themselves", () => {
    expect([OFFER_MINUTES, RUSH_HOURS]).toEqual([
      { min: 15, max: 1440 },
      { min: 0, max: 48 },
    ]);
    expect(ok(15, 0)).toBe(true);
    expect(ok(1440, 48)).toBe(true);
  });

  it.each([
    [14, 6],
    [1441, 6],
    [60, -1],
    [60, 49],
    [60.5, 6],
    [60, 1.5],
    [Number.NaN, 6],
  ])("refuses %s minutes with %s hours", (minutes, hours) => {
    expect(ok(minutes, hours)).toBe(false);
  });
});
