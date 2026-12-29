import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ERROR_MESSAGE_KEYS,
  GENERAL_ERROR_KEY,
  fail,
  failFromDatabase,
  ok,
} from "@/lib/errors";
import messages from "../../messages/en.json" with { type: "json" };

// The names the data model migrations raise (spec 0002). Each one must be on
// the list so a Server Action can turn it into a message.
const DATA_MODEL_ERRORS = [
  "invalid_input",
  "not_allowed",
  "request_id_missing",
  "request_id_reused",
  "person_not_found",
  "club_not_found",
  "not_a_member",
  "invalid_amount",
  "reason_required",
  "not_enough_credit",
  "charge_not_found",
  "charge_already_reversed",
  "payment_not_found",
  "payment_already_reversed",
  "payment_already_refunded",
  "over_allocated",
  "money_rows_are_final",
] as const;

// The names the waitlist migrations raise (spec 0010).
const WAITLIST_ERRORS = [
  "spot_offered",
  "spot_free",
  "already_waiting",
  "not_waiting",
] as const;

describe("ok and fail", () => {
  it("wraps data in a success result", () => {
    expect(ok({ id: "a" })).toEqual({ ok: true, data: { id: "a" } });
  });

  it("gives a bad formation its own message (spec 0005)", () => {
    expect(fail("invalid_formation")).toEqual({
      ok: false,
      error: "invalid_formation",
      messageKey: "errors.invalid_formation",
    });
  });

  it("gives a named error its message key", () => {
    expect(fail("invalid_input")).toEqual({
      ok: false,
      error: "invalid_input",
      messageKey: "errors.invalid_input",
    });
  });
});

describe("failFromDatabase", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([...DATA_MODEL_ERRORS, ...WAITLIST_ERRORS])(
    "turns a P0001 %s from the database into that named error",
    (name) => {
      const result = failFromDatabase({ code: "P0001", message: name }, "test");

      expect(result).toEqual({
        ok: false,
        error: name,
        messageKey: ERROR_MESSAGE_KEYS[name],
      });
      expect(console.error).not.toHaveBeenCalled();
    },
  );

  it("shows the general message and logs an unlisted business error", () => {
    const result = failFromDatabase(
      { code: "P0001", message: "something_new" },
      "book_spot",
    );

    expect(result).toEqual({
      ok: false,
      error: "unknown",
      messageKey: GENERAL_ERROR_KEY,
    });
    const line = JSON.parse(String(vi.mocked(console.error).mock.calls[0][0]));
    expect(line).toMatchObject({
      event: "action.unlisted_error",
      action: "book_spot",
      code: "P0001",
      message: "something_new",
    });
  });

  it("does not trust a listed name that comes with another error code", () => {
    const result = failFromDatabase(
      { code: "23505", message: "over_allocated" },
      "test",
    );

    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ error: "unknown" });
  });

  it("does not treat an inherited object key as an error name", () => {
    const result = failFromDatabase(
      { code: "P0001", message: "toString" },
      "test",
    );

    expect(result).toMatchObject({ error: "unknown" });
  });

  it("handles an error with no code and no message", () => {
    const result = failFromDatabase({ code: null, message: null }, "test");

    expect(result).toEqual({
      ok: false,
      error: "unknown",
      messageKey: GENERAL_ERROR_KEY,
    });
  });
});

// The names the game creation migration raises (spec 0005). Each one must be
// listed and must have its own line in messages/en.json.
const GAME_ERRORS = [
  "invalid_formation",
  "start_in_past",
  "invalid_spot_count",
  "field_not_found",
  "field_name_taken",
  "game_not_found",
  "game_changed",
  "game_started",
  "game_not_open",
  "format_locked",
  "spots_below_booked",
  "series_not_running",
] as const;

describe("game creation errors (spec 0005)", () => {
  it.each(GAME_ERRORS)("turns a P0001 %s into its own message", (name) => {
    const result = failFromDatabase({ code: "P0001", message: name }, "test");
    const key = `errors.${name}`;

    expect(result).toEqual({ ok: false, error: name, messageKey: key });
    expect(messages.errors).toHaveProperty(name);
  });
});

// The names the pitch booking functions raise (spec 0006). Each one has its
// own message, so a player knows why a spot did not save.
const BOOKING_ERRORS = [
  "not_a_member",
  "spot_taken",
  "spot_not_found",
  "keeper_spot_held",
  "already_booked",
  "game_full",
  "not_booked",
  "booking_not_found",
  "member_blocked",
  "payer_not_a_member",
  "game_ended",
] as const;

describe("pitch booking errors (spec 0006)", () => {
  it.each(BOOKING_ERRORS)("turns a P0001 %s into its own message", (name) => {
    const result = failFromDatabase({ code: "P0001", message: name }, "test");

    expect(result).toEqual({
      ok: false,
      error: name,
      messageKey: `errors.${name}`,
    });
    expect(messages.errors).toHaveProperty(name);
  });
});

// The names the activity record and undo raise (spec 0007, AC-16). Each one
// has its own message, so the confirm and the toast say why an undo did not
// save, and an edit to the record says it can't be changed.
const ACTIVITY_ERRORS = [
  "activity_not_found",
  "activity_not_undoable",
  "activity_already_undone",
  "undo_changed_since",
  "activity_is_final",
] as const;

describe("activity record errors (spec 0007)", () => {
  it.each(ACTIVITY_ERRORS)("turns a P0001 %s into its own message", (name) => {
    const result = failFromDatabase({ code: "P0001", message: name }, "test");

    expect(result).toEqual({
      ok: false,
      error: name,
      messageKey: `errors.${name}`,
    });
    expect(messages.errors).toHaveProperty(name);
  });

  it("gives the record's add only refusal the plain message the app shows", () => {
    expect(messages.errors.activity_is_final).toBe(
      "The record can not be changed. Make a new change to fix it.",
    );
  });
});
