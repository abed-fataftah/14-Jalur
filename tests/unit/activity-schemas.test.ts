import { describe, expect, it } from "vitest";
import {
  ACTIVITY_ACTIONS,
  MAX_REASON,
  MONEY_ACTIONS,
  activityActorFilterSchema,
  activityCursorSchema,
  activityFilterSchema,
  searchActorsSchema,
  toActivityChange,
  undoActivitySchema,
} from "@/features/activity/schemas";

// Spec 0007: the shapes of before and after, one Zod schema per action
// (AC-15), the imported partial shapes (AC-13), and the inputs of the undo,
// the feed filters and the who search. The shapes below are the ones the
// migrations write (live) and the backfill writes (imported).

const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000a2";
const C = "00000000-0000-4000-8000-0000000000c1";
const D = "00000000-0000-4000-8000-0000000000d1";

/** Parses a live row (not imported, not an undo). */
function live(action: string, before: unknown, after: unknown) {
  return toActivityChange(action, before, after, undefined, false);
}

/** Parses an imported row, as the backfill wrote it. */
function imported(action: string, before: unknown, after: unknown) {
  return toActivityChange(action, before, after, undefined, true);
}

describe("toActivityChange, live rows (AC-4, AC-15)", () => {
  it("reads a booking placed on a spot, with or without a new walk up", () => {
    expect(
      live(
        "booking_placed",
        {},
        { slot_no: 4, charge_id: C, amount_sen: 1500, walk_up_created: false },
      ),
    ).toEqual({
      action: "booking_placed",
      slotNo: 4,
      walkUpCreated: false,
      fromWaitlist: false,
    });
    expect(
      live("booking_placed", {}, { slot_no: 2, walk_up_created: true }),
    ).toEqual({
      action: "booking_placed",
      slotNo: 2,
      walkUpCreated: true,
      fromWaitlist: false,
    });
  });

  it("refuses a live booking placed with no walk_up_created key", () => {
    expect(live("booking_placed", {}, { slot_no: 4 })).toBeUndefined();
  });

  it("reads a move from one spot to another", () => {
    expect(live("booking_moved", { slot_no: 4 }, { slot_no: 7 })).toEqual({
      action: "booking_moved",
      fromSlot: 4,
      toSlot: 7,
    });
  });

  it("reads a swap from the dragged booking's side", () => {
    expect(
      live(
        "booking_swapped",
        {
          slot_no: 3,
          other_booking_id: D,
          other_person_id: B,
          other_slot_no: 8,
        },
        { slot_no: 8, other_slot_no: 3 },
      ),
    ).toEqual({
      action: "booking_swapped",
      slotNo: 3,
      otherSlotNo: 8,
      otherPersonId: B,
    });
  });

  it("reads a removal and a leave with the spot they ended on", () => {
    expect(
      live(
        "booking_ended",
        { slot_no: 4 },
        { status: "removed", reversed_charge_id: C, amount_sen: 1500 },
      ),
    ).toEqual({ action: "booking_ended", slotNo: 4, status: "removed" });
    expect(
      live("booking_ended", { slot_no: 9 }, { status: "cancelled" }),
    ).toEqual({ action: "booking_ended", slotNo: 9, status: "cancelled" });
  });

  it("refuses a live booking_ended with no spot", () => {
    expect(live("booking_ended", {}, { status: "removed" })).toBeUndefined();
  });

  it("reads a game made once or weekly", () => {
    const after = {
      starts_at: "2026-12-30T13:00:00Z",
      field_id: C,
      players_per_side: 7,
      price_sen: 1500,
      player_limit: 14,
    };
    expect(live("game_created", {}, { ...after, weekly: false })).toEqual({
      action: "game_created",
      weekly: false,
    });
    expect(live("game_created", {}, { ...after, weekly: true })).toEqual({
      action: "game_created",
      weekly: true,
    });
  });

  it("names the changed game columns in sentence order, counts moves and keeps the series change", () => {
    const change = live(
      "game_updated",
      { player_limit: 14, starts_at: "x", price_sen: 1500, unknown_col: 1 },
      {
        player_limit: 12,
        moved: [
          { booking_id: D, person_id: A, from_slot: 13, to_slot: 2 },
          { booking_id: C, person_id: B, from_slot: 14, to_slot: 5 },
        ],
        series: "rewritten",
      },
    );

    expect(change).toEqual({
      action: "game_updated",
      columns: ["price_sen", "starts_at", "player_limit"],
      moved: 2,
      series: "rewritten",
      repriced: undefined,
      toWaitlist: 0,
    });
  });

  it("reads an edit that changed no known column as no columns, no moves and no series", () => {
    expect(live("game_updated", {}, {})).toEqual({
      action: "game_updated",
      columns: [],
      moved: 0,
      series: undefined,
      repriced: undefined,
      toWaitlist: 0,
    });
  });

  it("refuses an edit whose series change is not a known one", () => {
    expect(live("game_updated", {}, { series: "paused" })).toBeUndefined();
  });

  it("reads a cancel with and without the series stopped", () => {
    expect(
      live("game_cancelled", {}, { status: "cancelled", series_stopped: true }),
    ).toEqual({ action: "game_cancelled", seriesStopped: true });
    expect(
      live(
        "game_cancelled",
        {},
        { status: "cancelled", series_stopped: false },
      ),
    ).toEqual({ action: "game_cancelled", seriesStopped: false });
  });

  it.each([
    ["series_stopped", { series_id: C }],
    ["game_opened", { series_id: C, starts_at: "2026-12-30T13:00:00Z" }],
    ["field_added", { field_id: C }],
    ["merge_undone", { merge_id: C }],
  ])("reads %s from its after", (action, after) => {
    expect(live(action, {}, after)).toEqual({ action });
  });

  it.each(["series_stopped", "game_opened", "field_added", "merge_undone"])(
    "refuses %s with an empty after",
    (action) => {
      expect(live(action, {}, {})).toBeUndefined();
    },
  );

  it("reads a role change as the role it gave", () => {
    expect(
      live(
        "role_changed",
        { role: "player", powers: [] },
        { role: "helper", powers: [] },
      ),
    ).toEqual({ action: "role_changed", role: "helper" });
  });

  it("refuses a live role change with no powers on a side", () => {
    expect(
      live("role_changed", { role: "player" }, { role: "helper" }),
    ).toBeUndefined();
  });

  it("reads a powers change as the powers it left", () => {
    expect(
      live(
        "powers_changed",
        { powers: ["bookings"] },
        { powers: ["bookings", "cash"] },
      ),
    ).toEqual({ action: "powers_changed", powers: ["bookings", "cash"] });
  });

  it("refuses a power the club does not have", () => {
    expect(
      live("powers_changed", { powers: [] }, { powers: ["everything"] }),
    ).toBeUndefined();
  });

  it("reads a phone move as the last 4 digits only, with no old number allowed", () => {
    expect(live("phone_moved", { last4: null }, { last4: "1234" })).toEqual({
      action: "phone_moved",
      last4: "1234",
    });
  });

  it("refuses a phone move that holds more than 4 digits (AC-15)", () => {
    expect(
      live("phone_moved", { last4: "1234" }, { last4: "60123451234" }),
    ).toBeUndefined();
  });

  it("reads a merge with both people", () => {
    expect(
      live(
        "people_merged",
        {},
        { merge_id: C, keep_person_id: A, merged_person_id: B },
      ),
    ).toEqual({ action: "people_merged", keepPersonId: A, mergedPersonId: B });
  });

  it("reads a sign up, new or taking over a record", () => {
    expect(
      live("member_joined", {}, { member_kind: "account", claimed: true }),
    ).toEqual({ action: "member_joined", claimed: true });
    expect(
      live("member_joined", {}, { member_kind: "account", claimed: false }),
    ).toEqual({ action: "member_joined", claimed: false });
  });

  it("reads a charge with its amount, kind and person", () => {
    expect(
      live(
        "charge_added",
        {},
        {
          amount_sen: 700,
          pot: "social",
          kind: "adjustment",
          person_id: A,
          payer_person_id: B,
        },
      ),
    ).toEqual({
      action: "charge_added",
      amountSen: 700,
      kind: "adjustment",
      personId: A,
    });
  });

  it("refuses a negative charge amount", () => {
    expect(
      live(
        "charge_added",
        {},
        {
          amount_sen: -700,
          pot: "social",
          kind: "adjustment",
          person_id: A,
          payer_person_id: B,
        },
      ),
    ).toBeUndefined();
  });

  it("reads a charge reversal, with or without its person", () => {
    expect(
      live(
        "charge_reversed",
        {},
        {
          reverses_charge_id: C,
          amount_sen: 900,
          released_sen: 0,
          person_id: A,
        },
      ),
    ).toEqual({ action: "charge_reversed", amountSen: 900, personId: A });
    expect(
      live(
        "charge_reversed",
        {},
        { reverses_charge_id: C, amount_sen: 900, released_sen: 0 },
      ),
    ).toEqual({
      action: "charge_reversed",
      amountSen: 900,
      personId: undefined,
    });
  });

  it("reads a payment with its direction and method", () => {
    expect(
      live(
        "payment_recorded",
        {},
        { direction: "in", method: "cash", amount_sen: 700, charge_ids: [C] },
      ),
    ).toEqual({
      action: "payment_recorded",
      amountSen: 700,
      direction: "in",
      method: "cash",
    });
  });

  it("refuses a live payment with no charge_ids list", () => {
    expect(
      live(
        "payment_recorded",
        {},
        { direction: "in", method: "cash", amount_sen: 700 },
      ),
    ).toBeUndefined();
  });

  it("reads a payment reversal with its amount", () => {
    expect(
      live("payment_reversed", {}, { reverses_payment_id: C, amount_sen: 900 }),
    ).toEqual({ action: "payment_reversed", amountSen: 900 });
  });
});

describe("toActivityChange, undo rows (AC-4, AC-11)", () => {
  it("reads an undo with its original change", () => {
    const change = toActivityChange(
      "undo",
      { booking_id: D, status: "removed" },
      { slot_no: 4, status: "active" },
      {
        action: "booking_ended",
        before: { slot_no: 4 },
        after: { status: "removed" },
      },
      false,
    );

    expect(change).toEqual({
      action: "undo",
      original: { action: "booking_ended", slotNo: 4, status: "removed" },
    });
  });

  it("still reads the undo when its original can't be shown", () => {
    expect(
      toActivityChange(
        "undo",
        {},
        {},
        { action: "booking_ended", before: {}, after: {} },
        false,
      ),
    ).toEqual({ action: "undo", original: undefined });
  });

  it("never nests an undo of an undo", () => {
    expect(
      toActivityChange(
        "undo",
        {},
        {},
        { action: "undo", before: {}, after: {} },
        false,
      ),
    ).toEqual({ action: "undo", original: undefined });
  });

  it("reads an undo whose original was not sent", () => {
    expect(toActivityChange("undo", {}, {}, undefined, false)).toEqual({
      action: "undo",
      original: undefined,
    });
  });
});

describe("toActivityChange, the fallback row (AC-15)", () => {
  it("gives undefined for an action the record does not know", () => {
    expect(live("booking_teleported", {}, {})).toBeUndefined();
  });

  it.each([null, "text", 7, []])(
    "gives undefined, never throws, for an after of %j",
    (after) => {
      expect(() => live("booking_moved", { slot_no: 1 }, after)).not.toThrow();
      expect(live("booking_moved", { slot_no: 1 }, after)).toBeUndefined();
    },
  );

  it("refuses a spot number below 1", () => {
    expect(
      live("booking_moved", { slot_no: 0 }, { slot_no: 3 }),
    ).toBeUndefined();
  });

  it("gives every known action except undo the fallback on empty shapes", () => {
    // game_updated reads an empty edit; undo reads its original;
    // no_show_cleared is empty when the mark had let nobody off (spec 0011).
    const lenient = new Set(["game_updated", "no_show_cleared", "undo"]);
    const strict = ACTIVITY_ACTIONS.filter((action) => !lenient.has(action));

    for (const action of strict) {
      expect(live(action, {}, {}), action).toBeUndefined();
    }
  });
});

describe("toActivityChange, imported rows (AC-13)", () => {
  // The shapes the backfill writes: an empty before (powers keep theirs),
  // and only what the history kept.

  it("reads an imported booking with no walk up key as not a walk up", () => {
    expect(
      imported(
        "booking_placed",
        {},
        { slot_no: 6, charge_id: C, amount_sen: 1500 },
      ),
    ).toEqual({
      action: "booking_placed",
      slotNo: 6,
      walkUpCreated: false,
      fromWaitlist: false,
    });
  });

  it("reads an imported removal that kept no spot", () => {
    expect(
      imported(
        "booking_ended",
        {},
        { status: "removed", reversed_charge_id: C, amount_sen: 1500 },
      ),
    ).toEqual({
      action: "booking_ended",
      slotNo: undefined,
      status: "removed",
    });
  });

  it("reads an imported game made with only whether it was weekly", () => {
    expect(imported("game_created", {}, { weekly: true })).toEqual({
      action: "game_created",
      weekly: true,
    });
  });

  it("reads an imported tick game with or without its series", () => {
    expect(
      imported("game_opened", {}, { starts_at: "2026-12-30T13:00:00Z" }),
    ).toEqual({ action: "game_opened" });
    expect(
      imported(
        "game_opened",
        {},
        { series_id: C, starts_at: "2026-12-30T13:00:00Z" },
      ),
    ).toEqual({ action: "game_opened" });
  });

  it("reads an imported role change with only the new role", () => {
    expect(imported("role_changed", {}, { role: "owner" })).toEqual({
      action: "role_changed",
      role: "owner",
    });
  });

  it("reads an imported grant and an imported revoke of one power", () => {
    expect(
      imported("powers_changed", { powers: [] }, { powers: ["cash"] }),
    ).toEqual({ action: "powers_changed", powers: ["cash"] });
    expect(
      imported("powers_changed", { powers: ["cash"] }, { powers: [] }),
    ).toEqual({ action: "powers_changed", powers: [] });
  });

  it("reads an imported member with no claimed key as new", () => {
    expect(imported("member_joined", {}, { member_kind: "walk_up" })).toEqual({
      action: "member_joined",
      claimed: false,
    });
  });

  it("reads an imported charge reversal with no released amount", () => {
    expect(
      imported(
        "charge_reversed",
        {},
        { reverses_charge_id: C, amount_sen: 900, person_id: A },
      ),
    ).toEqual({ action: "charge_reversed", amountSen: 900, personId: A });
  });

  it("reads an imported payment with no charge list", () => {
    expect(
      imported(
        "payment_recorded",
        {},
        { direction: "out", method: "transfer", amount_sen: 500 },
      ),
    ).toEqual({
      action: "payment_recorded",
      amountSen: 500,
      direction: "out",
      method: "transfer",
    });
  });

  it("reads an imported adjustment charge and a payment reversal like live ones", () => {
    expect(
      imported(
        "charge_added",
        {},
        {
          amount_sen: 300,
          pot: "team",
          kind: "adjustment",
          person_id: A,
          payer_person_id: A,
        },
      ),
    ).toMatchObject({ action: "charge_added", amountSen: 300 });
    expect(
      imported(
        "payment_reversed",
        {},
        { reverses_payment_id: C, amount_sen: 50 },
      ),
    ).toEqual({ action: "payment_reversed", amountSen: 50 });
  });

  it("does not let the imported shapes loosen a live row", () => {
    expect(live("game_created", {}, { weekly: true })).toBeUndefined();
    expect(live("role_changed", {}, { role: "owner" })).toBeUndefined();
  });
});

describe("MONEY_ACTIONS (AC-8, spec 0008 AC-15, AC-29)", () => {
  it("asks for a reason only on charges, payments, approved receipts and cash", () => {
    expect([...MONEY_ACTIONS].toSorted()).toEqual([
      "cash_handed_over",
      "cash_recorded",
      "charge_added",
      "payment_recorded",
      "proof_approved",
    ]);
  });
});

describe("undoActivitySchema (AC-8, AC-12)", () => {
  const base = {
    requestId: "00000000-0000-4000-8000-000000000001",
    activityId: "00000000-0000-4000-8000-0000000000e1",
  };

  it("accepts an undo with no reason", () => {
    expect(undoActivitySchema.safeParse(base).success).toBe(true);
  });

  it("trims the reason", () => {
    expect(
      undoActivitySchema.parse({ ...base, reason: "  wrong amount  " }).reason,
    ).toBe("wrong amount");
  });

  it(`accepts a reason of exactly ${MAX_REASON} letters after trimming`, () => {
    expect(
      undoActivitySchema.safeParse({
        ...base,
        reason: ` ${"a".repeat(MAX_REASON)} `,
      }).success,
    ).toBe(true);
  });

  it(`refuses a reason over ${MAX_REASON} letters`, () => {
    expect(
      undoActivitySchema.safeParse({
        ...base,
        reason: "a".repeat(MAX_REASON + 1),
      }).success,
    ).toBe(false);
  });

  it.each(["requestId", "activityId"] as const)(
    "refuses a %s that is not a uuid",
    (key) => {
      expect(
        undoActivitySchema.safeParse({ ...base, [key]: "not-a-uuid" }).success,
      ).toBe(false);
    },
  );
});

describe("the feed inputs (AC-4)", () => {
  it("takes a person, System or Before records began as who did it", () => {
    expect(activityActorFilterSchema.safeParse(A).success).toBe(true);
    expect(activityActorFilterSchema.safeParse("system").success).toBe(true);
    expect(activityActorFilterSchema.safeParse("unknown").success).toBe(true);
    expect(activityActorFilterSchema.safeParse("everyone").success).toBe(false);
  });

  it("takes only the known areas", () => {
    expect(activityFilterSchema.safeParse({ area: "cash" }).success).toBe(true);
    expect(activityFilterSchema.safeParse({ area: "team" }).success).toBe(
      false,
    );
  });

  it("takes a cursor with a time that carries its offset", () => {
    expect(
      activityCursorSchema.safeParse({
        createdAt: "2026-12-26T10:00:00.123456+00:00",
        id: C,
      }).success,
    ).toBe(true);
    expect(
      activityCursorSchema.safeParse({ createdAt: "yesterday", id: C }).success,
    ).toBe(false);
  });

  it("trims the who search and refuses an empty or over long one", () => {
    expect(searchActorsSchema.parse({ search: "  ali " }).search).toBe("ali");
    expect(searchActorsSchema.safeParse({ search: "   " }).success).toBe(false);
    expect(
      searchActorsSchema.safeParse({ search: "a".repeat(41) }).success,
    ).toBe(false);
  });
});

describe("toActivityChange, waitlist rows (spec 0010, AC-24, AC-25)", () => {
  const settings = { offer_minutes: 60, rush_hours: 6 };

  it("reads each waitlist change as the migrations write it", () => {
    expect(live("waitlist_joined", {}, { entry_id: A })).toEqual({
      action: "waitlist_joined",
    });
    expect(
      live("waitlist_left", { entry_id: A }, { status: "passed" }),
    ).toEqual({ action: "waitlist_left", status: "passed" });
    expect(
      live("waitlist_moved", { entry_id: A, rank: 3 }, { rank: 1 }),
    ).toEqual({ action: "waitlist_moved", fromRank: 3, toRank: 1 });
    expect(
      live(
        "waitlist_removed",
        { entry_id: A, rank: 2, next_entry_id: B },
        { status: "removed" },
      ),
    ).toEqual({ action: "waitlist_removed", rank: 2 });
    expect(
      live("waitlist_settings_changed", settings, {
        offer_minutes: 30,
        rush_hours: 4,
      }),
    ).toEqual({
      action: "waitlist_settings_changed",
      offerMinutes: 30,
      rushHours: 4,
    });
  });

  it("marks a booking that came from the waitlist (AC-16)", () => {
    expect(
      live(
        "booking_placed",
        {},
        { slot_no: 4, walk_up_created: false, from_waitlist: true },
      ),
    ).toMatchObject({ fromWaitlist: true });
  });

  it.each([
    ["waitlist_left", { entry_id: A }, { status: "removed" }],
    ["waitlist_moved", { entry_id: A }, { rank: 1 }],
    ["waitlist_removed", { entry_id: A, rank: 0 }, { status: "removed" }],
    [
      "waitlist_settings_changed",
      settings,
      { offer_minutes: 5, rush_hours: 6 },
    ],
  ])("refuses a %s row in the wrong shape", (action, before, after) => {
    expect(live(action, before, after)).toBeUndefined();
  });
});
