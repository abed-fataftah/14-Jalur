import { z } from "zod";
import { logger } from "@/lib/logger";
import { toNoticeFailure } from "@/lib/notify/failures";
import { readTwilioRequest } from "@/lib/notify/webhook";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * POST /api/twilio/status?notice=<notice id>. Twilio's delivery report for
 * one message (spec 0009, AC-20). Checks the signature, then hands the
 * status to Postgres, which finds the notice by the id in the address (so a
 * report that arrives before the send result is saved still lands) and only
 * ever moves it forward. A bad signature gets 403 and changes nothing; an
 * unknown notice is ignored with 200.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noticeIdSchema = z.uuid();

export async function POST(request: Request) {
  const notice = new URL(request.url).searchParams.get("notice");
  const checked = await readTwilioRequest(request);
  if (!checked.ok) {
    logger.warn("twilio.status.refused");
    return new Response(null, { status: 403 });
  }

  const noticeId = noticeIdSchema.safeParse(notice);
  if (!noticeId.success) {
    return new Response(null, { status: 200 });
  }

  const status = checked.params.MessageStatus ?? "";
  const errorCode = checked.params.ErrorCode;
  const reason =
    errorCode === undefined || errorCode === ""
      ? undefined
      : toNoticeFailure(errorCode).reason;

  const { error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_notice_status", {
      notice_id: noticeId.data,
      sid: checked.params.MessageSid ?? "",
      status,
      reason,
    });
  if (error) {
    // Twilio tries the callback again on a 5xx.
    logger.error("twilio.status.save_failed", {
      notice_id: noticeId.data,
      code: error.code,
    });
    return new Response(null, { status: 500 });
  }
  return new Response(null, { status: 200 });
}
