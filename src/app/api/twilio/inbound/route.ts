import twilio from "twilio";
import { logger } from "@/lib/logger";
import { autoReplyText, autoReplySchema } from "@/lib/notify/auto-reply";
import { readTwilioRequest } from "@/lib/notify/webhook";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * POST /api/twilio/inbound. A WhatsApp message sent to the club's number
 * (spec 0009, AC-22). Checks the signature, then asks Postgres whether a
 * reply is due (at most one per number in 24 hours) and for whom. Answers
 * with TwiML: one message saying the number only sends updates, or an
 * empty response. The incoming text is never read or stored.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function twiml(text: string | undefined): Response {
  const response = new twilio.twiml.MessagingResponse();
  if (text !== undefined) {
    response.message(text);
  }
  return new Response(response.toString(), {
    status: 200,
    headers: { "content-type": "text/xml; charset=utf-8" },
  });
}

export async function POST(request: Request) {
  const checked = await readTwilioRequest(request);
  if (!checked.ok) {
    logger.warn("twilio.inbound.refused");
    return new Response(null, { status: 403 });
  }

  const from = (checked.params.From ?? "").replace(/^whatsapp:/, "");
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
