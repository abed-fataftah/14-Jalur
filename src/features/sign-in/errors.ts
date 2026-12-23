import type { ErrorName } from "@/lib/errors";

/** The wait shown when a rate limit error does not say how long. */
export const DEFAULT_WAIT_SECONDS = 60;

type AuthErrorLike = {
  readonly code?: string | undefined;
  readonly message?: string | undefined;
  readonly status?: number | undefined;
};

export type SignInError = {
  readonly name: Extract<
    ErrorName,
    | "invalid_phone"
    | "too_many_tries"
    | "captcha_failed"
    | "send_failed"
    | "code_invalid"
    | "phone_in_use"
  >;
  /** Only with too_many_tries: how long to wait. */
  readonly waitSeconds?: number;
  /** The project's hourly code limit was hit (logged by the action). */
  readonly hourlyLimit?: boolean;
};

// Twilio Verify's "Max check attempts reached" (60202) and "Max send
// attempts reached" (60203) come back inside Supabase's message.
const TWILIO_TOO_MANY = /6020[23]|max (check|send) attempts/i;
const WAIT_SECONDS = /after (\d+) seconds?/i;

function waitFrom(message: string): number | undefined {
  const match = WAIT_SECONDS.exec(message);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * Turns a Supabase Auth error (and the Twilio Verify error inside it) into
 * one of the sign in error names. Pure. Supabase cannot tell a wrong code
 * from an expired one with Twilio Verify, so both are code_invalid.
 */
export function toSignInError(error: AuthErrorLike): SignInError {
  const code = error.code ?? "";
  const message = error.message ?? "";

  if (TWILIO_TOO_MANY.test(message)) {
    return { name: "too_many_tries", waitSeconds: DEFAULT_WAIT_SECONDS };
  }

  switch (code) {
    case "over_sms_send_rate_limit":
    case "over_request_rate_limit": {
      const wait = waitFrom(message);
      return wait === undefined
        ? {
            name: "too_many_tries",
            waitSeconds: DEFAULT_WAIT_SECONDS,
            hourlyLimit: code === "over_sms_send_rate_limit",
          }
        : { name: "too_many_tries", waitSeconds: wait };
    }
    case "otp_expired":
    case "invalid_credentials":
      return { name: "code_invalid" };
    case "captcha_failed":
      return { name: "captcha_failed" };
    case "phone_exists":
      return { name: "phone_in_use" };
    case "validation_failed":
      return { name: "invalid_phone" };
    default:
      if (error.status === 429) {
        return {
          name: "too_many_tries",
          waitSeconds: waitFrom(message) ?? DEFAULT_WAIT_SECONDS,
        };
      }
      return { name: "send_failed" };
  }
}
