import { describe, expect, it } from "vitest";
import {
  mergePeopleSchema,
  movePhoneSchema,
  setHelperPowersSchema,
  setRoleSchema,
} from "@/features/players/schemas";
import { DEFAULT_WAIT_SECONDS, toSignInError } from "@/features/sign-in/errors";
import {
  createCardSchema,
  sendCodeSchema,
  verifyCodeSchema,
} from "@/features/sign-in/schemas";
import {
  RESEND_SECONDS,
  formatWait,
  secondsLeft,
} from "@/features/sign-in/wait";
import { ERROR_MESSAGE_KEYS, failFromDatabase } from "@/lib/errors";
import { maskPhone } from "@/lib/logger";
import messages from "../../messages/en.json" with { type: "json" };

// Spec 0004: AC-4 (too many tries, wrong code), the wait and countdown rows
// of the verify value sourcing table, the action input checks, and AC-18
// (logs carry only ****1234).

const SPEC_0004_ERRORS = [
  "invalid_phone",
  "country_not_allowed",
  "too_many_tries",
  "captcha_failed",
  "send_failed",
  "code_invalid",
  "display_name_taken",
  "account_unavailable",
  "phone_in_use",
  "phone_change_failed",
  "member_not_found",
  "owner_role_fixed",
  "not_a_helper",
  "own_payment_not_allowed",
  "merge_two_accounts",
  "merge_booking_clash",
  "merge_not_allowed",
  "merge_not_found",
  "merge_undo_blocked",
] as const;

function messageAt(key: string): unknown {
  return key
    .split(".")
    .reduce<unknown>(
      (node, part) =>
        typeof node === "object" && node !== null && part in node
          ? (node as Record<string, unknown>)[part]
          : undefined,
      messages,
    );
}

describe("toSignInError", () => {
  it("reads the wait from Supabase's message (after 57 seconds gives 57)", () => {
    expect(
      toSignInError({
        code: "over_sms_send_rate_limit",
        message:
          "For security purposes, you can only request this after 57 seconds.",
      }),
    ).toEqual({ name: "too_many_tries", waitSeconds: 57 });
  });

  it("falls back to a 60 second wait and flags the hourly limit", () => {
    expect(
      toSignInError({ code: "over_sms_send_rate_limit", message: "limit" }),
    ).toEqual({
      name: "too_many_tries",
      waitSeconds: DEFAULT_WAIT_SECONDS,
      hourlyLimit: true,
    });
  });

  it("does not flag the hourly limit for the request rate limit", () => {
    expect(
      toSignInError({ code: "over_request_rate_limit", message: "slow down" }),
    ).toEqual({
      name: "too_many_tries",
      waitSeconds: 60,
      hourlyLimit: false,
    });
  });

  it.each([
    "Max check attempts reached (60202)",
    "Error 60203",
    "max send attempts reached",
  ])("treats Twilio's %j as too many tries", (message) => {
    expect(toSignInError({ code: "sms_send_failed", message })).toEqual({
      name: "too_many_tries",
      waitSeconds: 60,
    });
  });

  it.each(["otp_expired", "invalid_credentials"])(
    "names %s a wrong or expired code",
    (code) => {
      expect(toSignInError({ code, message: "Token has expired" })).toEqual({
        name: "code_invalid",
      });
    },
  );

  it.each([
    ["captcha_failed", "captcha_failed"],
    ["phone_exists", "phone_in_use"],
    ["validation_failed", "invalid_phone"],
  ])("maps %s to %s", (code, name) => {
    expect(toSignInError({ code, message: "" })).toEqual({ name });
  });

  it("treats an unknown 429 as too many tries", () => {
    expect(
      toSignInError({ code: "", message: "after 12 seconds", status: 429 }),
    ).toEqual({ name: "too_many_tries", waitSeconds: 12 });
  });

  it("treats anything else as a failed send", () => {
    expect(toSignInError({})).toEqual({ name: "send_failed" });
    expect(toSignInError({ code: "unexpected", status: 500 })).toEqual({
      name: "send_failed",
    });
  });
});

describe("formatWait and secondsLeft", () => {
  it("shows a full resend wait as 1:00", () => {
    expect(formatWait(RESEND_SECONDS)).toBe("1:00");
  });

  it.each([
    [57, "0:57"],
    [5, "0:05"],
    [0, "0:00"],
    [-3, "0:00"],
    [4.2, "0:05"],
    [125, "2:05"],
  ])("shows %d seconds as %s", (seconds, shown) => {
    expect(formatWait(seconds)).toBe(shown);
  });

  it("rounds the time left up to whole seconds", () => {
    expect(secondsLeft(10_001, 0)).toBe(11);
    expect(secondsLeft(60_000, 0)).toBe(60);
  });

  it("never goes below 0 once the moment has passed", () => {
    expect(secondsLeft(1_000, 5_000)).toBe(0);
  });
});

describe("sign in schemas", () => {
  const sendCode = {
    country: "MY",
    nationalNumber: "123456711",
    captchaToken: "token",
  };

  it("accepts a code request with a captcha token", () => {
    expect(sendCodeSchema.safeParse(sendCode).success).toBe(true);
  });

  it("refuses a code request without a captcha token", () => {
    expect(
      sendCodeSchema.safeParse({ ...sendCode, captchaToken: "" }).success,
    ).toBe(false);
  });

  it("refuses a channel other than whatsapp or sms", () => {
    expect(
      sendCodeSchema.safeParse({ ...sendCode, channel: "email" }).success,
    ).toBe(false);
  });

  it("refuses a country that is not two capital letters", () => {
    expect(
      sendCodeSchema.safeParse({ ...sendCode, country: "my" }).success,
    ).toBe(false);
  });

  it("accepts only a 6 digit code for an E.164 phone", () => {
    const phone = "+60123456711";

    expect(verifyCodeSchema.safeParse({ phone, code: "123456" }).success).toBe(
      true,
    );
    expect(verifyCodeSchema.safeParse({ phone, code: "12345" }).success).toBe(
      false,
    );
    expect(verifyCodeSchema.safeParse({ phone, code: "12345a" }).success).toBe(
      false,
    );
    expect(
      verifyCodeSchema.safeParse({ phone: "60123456711", code: "123456" })
        .success,
    ).toBe(false);
  });

  it("accepts a card with a request id, a name and a known position", () => {
    const card = {
      requestId: crypto.randomUUID(),
      displayName: "Ali",
      favouritePosition: "keeper",
    };

    expect(createCardSchema.safeParse(card).success).toBe(true);
    expect(
      createCardSchema.safeParse({ ...card, favouritePosition: "striker" })
        .success,
    ).toBe(false);
    expect(
      createCardSchema.safeParse({ ...card, displayName: "" }).success,
    ).toBe(false);
    expect(
      createCardSchema.safeParse({ ...card, requestId: "not-a-uuid" }).success,
    ).toBe(false);
  });
});

describe("players schemas", () => {
  const ids = {
    requestId: crypto.randomUUID(),
    memberId: crypto.randomUUID(),
  };

  it("lets the owner set only player or helper, never owner (AC-12)", () => {
    expect(setRoleSchema.safeParse({ ...ids, role: "helper" }).success).toBe(
      true,
    );
    expect(setRoleSchema.safeParse({ ...ids, role: "owner" }).success).toBe(
      false,
    );
  });

  it("accepts the six powers and nothing else (AC-13)", () => {
    expect(
      setHelperPowersSchema.safeParse({
        ...ids,
        powers: ["bookings", "games", "payments", "cash", "players", "team"],
      }).success,
    ).toBe(true);
    expect(
      setHelperPowersSchema.safeParse({ ...ids, powers: [] }).success,
    ).toBe(true);
    expect(
      setHelperPowersSchema.safeParse({ ...ids, powers: ["admin"] }).success,
    ).toBe(false);
  });

  it("needs a person and a number to move a phone", () => {
    const move = {
      ...ids,
      personId: crypto.randomUUID(),
      country: "MY",
      nationalNumber: "123456720",
    };

    expect(movePhoneSchema.safeParse(move).success).toBe(true);
    expect(
      movePhoneSchema.safeParse({ ...move, nationalNumber: "" }).success,
    ).toBe(false);
  });

  it("needs two person ids to merge", () => {
    expect(
      mergePeopleSchema.safeParse({
        ...ids,
        keepPersonId: crypto.randomUUID(),
        mergePersonId: "nope",
      }).success,
    ).toBe(false);
  });
});

describe("spec 0004 error names", () => {
  it.each(SPEC_0004_ERRORS)(
    "turns a P0001 %s into that error with a message that exists",
    (name) => {
      const result = failFromDatabase({ code: "P0001", message: name }, "test");

      expect(result).toMatchObject({ ok: false, error: name });
      expect(typeof messageAt(ERROR_MESSAGE_KEYS[name])).toBe("string");
    },
  );

  it("passes the suggested name of display_name_taken on as the detail (AC-6)", () => {
    expect(
      failFromDatabase(
        { code: "P0001", message: "display_name_taken", details: "Ali 2" },
        "createCard",
      ),
    ).toEqual({
      ok: false,
      error: "display_name_taken",
      messageKey: "card.name.taken",
      detail: "Ali 2",
    });
  });
});

describe("maskPhone (AC-18)", () => {
  it("keeps only the last 4 digits for a log line", () => {
    expect(maskPhone("+60123456711")).toBe("****6711");
  });

  it("shows nothing of a phone of 4 digits or fewer", () => {
    expect(maskPhone("6711")).toBe("****");
    expect(maskPhone("")).toBe("****");
  });
});
