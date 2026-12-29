import twilio from "twilio";
import { publicEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { autoReplyText, autoReplySchema } from "@/lib/notify/auto-reply";
import { siteLink } from "@/lib/notify/links";
import {
  parseWaitlistButton,
  requestIdFromSid,
  waitlistAnswerSchema,
  waitlistFailedText,
  waitlistReplyText,
  type WaitlistButton,
} from "@/lib/notify/waitlist-reply";
import { readTwilioRequest } from "@/lib/notify/webhook";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { trackEvent } from "@/lib/track";

/**
 * POST /api/twilio/inbound. A WhatsApp message sent to the club's number
 * (spec 0009, AC-22). Checks the signature first. A tap on a waitlist
 * button (spec 0010, AC-12 to AC-15) books or passes in Postgres and always
 * gets an answer. Anything else asks Postgres whether a reply is due (at
 * most one per number in 24 hours) and for whom, and answers with one
 * message saying the number only sends updates, or an empty response. The
 * button code is read; the incoming text is never read or stored.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function twiml(text: string | undefined, statusCallback?: string): Response {
  const response = new twilio.twiml.MessagingResponse();
  if (text !== undefined) {
    response.message(
      statusCallback === undefined ? {} : { statusCallback },
      text,
    );
  }
  return new Response(response.toString(), {
    status: 200,
    headers: { "content-type": "text/xml; charset=utf-8" },
  });
}

/**
 * Answers a tap on "Yes, book me" or "No, pass". The request id comes from
 * the message's own id, so the same tap delivered twice reads the stored
 * answer. Logs the result and the waiting place only, never the phone.
 */
async function answerButton(
  button: WaitlistButton,
  phone: string,
  messageSid: string,
): Promise<Response> {
  const siteUrl = publicEnv.NEXT_PUBLIC_SITE_URL;
  const { data, error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_answer_waitlist", {
      request_id: requestIdFromSid(messageSid),
      phone,
      answer: button.answer,
      entry_id: button.entryId,
    });
  if (error) {
    logger.error("twilio.waitlist.failed", { code: error.code });
    return twiml(waitlistFailedText(siteUrl));
  }
  const answer = waitlistAnswerSchema.safeParse(data);
  if (!answer.success) {
    logger.error("twilio.waitlist.unreadable", { entry_id: button.entryId });
    return twiml(waitlistFailedText(siteUrl));
  }
  trackEvent("waitlist_answered", {
    result: answer.data.result,
    entry_id: button.entryId,
  });
  return twiml(
    waitlistReplyText(answer.data, siteUrl),
    answer.data.result === "booked"
      ? siteLink(siteUrl, `/api/twilio/status?notice=${answer.data.notice_id}`)
      : undefined,
  );
}

export async function POST(request: Request) {
  const checked = await readTwilioRequest(request);
  if (!checked.ok) {
    logger.warn("twilio.inbound.refused");
    return new Response(null, { status: 403 });
  }

  const from = (checked.params.From ?? "").replace(/^whatsapp:/, "");
  const button = parseWaitlistButton(checked.params.ButtonPayload);
  const messageSid = checked.params.MessageSid ?? "";
  if (button !== undefined && messageSid !== "") {
    return answerButton(button, from, messageSid);
  }

  const { data, error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_auto_reply", { phone: from });
  if (error) {
    logger.error("twilio.inbound.failed", { code: error.code });
    return twiml(undefined);
  }

  const reply = autoReplySchema.safeParse(data);
  if (!reply.success) {
    logger.error("twilio.inbound.unreadable");
    return twiml(undefined);
  }
  return twiml(autoReplyText(reply.data));
}
