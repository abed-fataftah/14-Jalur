"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getCaller, readSignedInCaller } from "@/lib/auth/caller";
import { HOME_PATH } from "@/lib/auth/safe-next";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { logger, maskPhone } from "@/lib/logger";
import { parseMobile } from "@/lib/phone";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { LOCALE_COOKIE, LOCALES } from "@/i18n/request";
import { toSignInError, type SignInError } from "./errors";
import { getSignInSettings, type SignInChannel } from "./queries";
import {
  createCardSchema,
  sendCodeSchema,
  verifyCodeSchema,
  type CreateCardInput,
  type SendCodeInput,
  type VerifyCodeInput,
} from "./schemas";

export type CodeSent = {
  readonly channel: SignInChannel;
  /** The number the code went to, E.164. The caller typed it themself. */
  readonly phone: string;
};

export type VerifyOutcome = "ready" | "needs_card";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

function failSignIn(error: SignInError): ActionResult<never> {
  return fail(
    error.name,
    error.waitSeconds === undefined ? undefined : String(error.waitSeconds),
  );
}

/**
 * Step 1: checks the number against the club's allowed countries (again on
 * the server), then asks Supabase Auth to send a code by the chosen channel.
 * Every request carries a fresh Turnstile token, which Supabase checks.
 */
export async function sendCode(
  input: SendCodeInput,
): Promise<ActionResult<CodeSent>> {
  const parsed = sendCodeSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_phone");
  }

  const caller = await getCaller();
  const settings = await getSignInSettings(caller);
  const phone = parseMobile(
    parsed.data.country,
    parsed.data.nationalNumber,
    settings.allowedCountries,
  );
  if (!phone.ok) {
    return fail(phone.error);
  }

  const channel = parsed.data.channel ?? settings.channel;
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithOtp({
    phone: phone.e164,
    options: { channel, captchaToken: parsed.data.captchaToken },
  });

  if (error) {
    const named = toSignInError(error);
    if (named.hourlyLimit === true) {
      logger.warn("sign_in.hourly_limit_hit", { phone: maskPhone(phone.e164) });
    }
    logger.info("sign_in.code_refused", {
      phone: maskPhone(phone.e164),
      channel,
      reason: named.name,
      code: error.code ?? null,
    });
    return failSignIn(named);
  }

  logger.info("sign_in.code_sent", { phone: maskPhone(phone.e164), channel });
  return ok({ channel, phone: phone.e164 });
}

/**
 * Step 2: checks the code. On success the session cookies are set, and the
 * result says whether the caller already has a card (ready) or makes one at
 * step 3 (needs_card). A person's language goes into the locale cookie.
 */
export async function verifyCode(
  input: VerifyCodeInput,
): Promise<ActionResult<VerifyOutcome>> {
  const parsed = verifyCodeSchema.safeParse(input);
  if (!parsed.success) {
    return fail("code_invalid");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.verifyOtp({
    phone: parsed.data.phone,
    token: parsed.data.code,
    type: "sms",
  });
  if (error || !data.user) {
    return failSignIn(toSignInError(error ?? {}));
  }

  const caller = await readSignedInCaller(data.user.id, parsed.data.phone);
  logger.info("sign_in.code_verified", {
    phone: maskPhone(parsed.data.phone),
    outcome: caller.kind,
  });
  if (caller.kind !== "person") {
    return ok("needs_card");
  }

  if (LOCALES.some((locale) => locale === caller.locale)) {
    const cookieStore = await cookies();
    cookieStore.set(LOCALE_COOKIE, caller.locale, {
      path: "/",
      sameSite: "lax",
      maxAge: ONE_YEAR_SECONDS,
    });
  }
  return ok("ready");
}

/**
 * Step 3: makes (or takes over) the caller's person and member row with
 * their display name and favourite position, through api.complete_sign_up.
 * A taken name comes back with a free suggestion in the detail.
 */
export async function createCard(
  input: CreateCardInput,
): Promise<ActionResult<"ready">> {
  const parsed = createCardSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }

  const caller = await getCaller();
  if (caller.kind === "visitor") {
    return fail("not_signed_in");
  }
  if (caller.kind === "person") {
    return ok("ready");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("complete_sign_up", {
    request_id: parsed.data.requestId,
    display_name: parsed.data.displayName,
    favourite_position: parsed.data.favouritePosition,
  });
  if (error) {
    return failFromDatabase(error, "createCard");
  }

  logger.info("sign_in.card_created", {
    phone: caller.phone === undefined ? null : maskPhone(caller.phone),
  });
  return ok("ready");
}

/** Ends this device's session only (scope local), then goes home. */
export async function signOut(): Promise<never> {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: "local" });
  redirect(HOME_PATH);
}
