import "server-only";
import twilio from "twilio";
import { publicEnv, serverEnv } from "@/lib/env";
import { siteLink } from "./links";

/** A Twilio webhook that passed the signature check, with its form fields. */
export type TwilioRequest =
  | { readonly ok: true; readonly params: Readonly<Record<string, string>> }
  | { readonly ok: false };

/** A posted form as plain text fields; files are never expected and are left out. Pure. */
export function formFields(form: FormData): Readonly<Record<string, string>> {
  return Object.fromEntries(
    [...form.entries()].flatMap(([key, value]) =>
      typeof value === "string" ? [[key, value]] : [],
    ),
  );
}

/**
 * Reads a Twilio webhook and checks its signature (spec 0009, Webhooks): an
 * HMAC over the full public URL, query included, and the form fields, with
 * the auth token. Refused when the token is not set, the header is
 * missing, or the signature does not match. The URL is built from
 * NEXT_PUBLIC_SITE_URL, the address Twilio was given, never from the
 * request's own host.
 */
export async function readTwilioRequest(
  request: Request,
): Promise<TwilioRequest> {
  const token = serverEnv().TWILIO_AUTH_TOKEN;
  const signature = request.headers.get("x-twilio-signature");
  if (token === undefined || token === "" || signature === null) {
    return { ok: false };
  }

  const fields = await request
    .formData()
    .then(formFields)
    .catch(() => undefined);
  if (fields === undefined) {
    return { ok: false };
  }

  const { pathname, search } = new URL(request.url);
  const url = siteLink(publicEnv.NEXT_PUBLIC_SITE_URL, `${pathname}${search}`);
  return twilio.validateRequest(token, signature, url, { ...fields })
    ? { ok: true, params: fields }
    : { ok: false };
}
