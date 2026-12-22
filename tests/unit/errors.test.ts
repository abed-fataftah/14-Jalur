import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ERROR_MESSAGE_KEYS,
  GENERAL_ERROR_KEY,
  fail,
  failFromDatabase,
  ok,
} from "@/lib/errors";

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

describe("ok and fail", () => {
  it("wraps data in a success result", () => {
    expect(ok({ id: "a" })).toEqual({ ok: true, data: { id: "a" } });
  });

  it("maps a bad formation to the check what you entered message (spec 0003)", () => {
    expect(fail("invalid_formation")).toEqual({
      ok: false,
      error: "invalid_formation",
      messageKey: "errors.invalid_input",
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

  it.each(DATA_MODEL_ERRORS)(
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
