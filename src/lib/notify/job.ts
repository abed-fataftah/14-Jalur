import "server-only";
import { z } from "zod";
import type { Database } from "@/lib/database.types";
import { publicEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { sendWhatsApp } from "./index";
import { NOTICE_KINDS, type FailureReason } from "./kinds";
import { siteLink } from "./links";
import { templateVariables } from "./templates";

type Job = Database["public"]["Tables"]["jobs"]["Row"];

/** A send_notice job gets five tries (app.job_max_tries). */
const LAST_TRY = 5;

const preparedSchema = z.object({
  notice_id: z.uuid(),
  kind: z.enum(NOTICE_KINDS),
  template: z.enum([...NOTICE_KINDS, "booking_received_pay"]),
  locale: z.string().min(2),
  phone: z.string().regex(/^\+[1-9][0-9]{7,14}$/),
  values: z.record(z.string(), z.unknown()),
  content_sid: z.string().regex(/^HX[0-9a-f]{32}$/),
  club_time_zone: z.string().min(1),
  currency: z.string().regex(/^[A-Z]{3}$/),
  game_id: z.uuid().nullable(),
  booking_id: z.uuid().nullable(),
  proof_id: z.uuid().nullable(),
});

function api() {
  return createSupabaseAdminClient().schema("api");
}

async function markFailed(
  noticeId: string,
  reason: FailureReason,
): Promise<void> {
  const { error } = await api().rpc("system_notice_failed", {
    notice_id: noticeId,
    reason,
  });
  if (error) {
    throw new Error(`notice_failed_save: ${error.code ?? ""}`);
  }
}

/**
 * The send_notice job (spec 0009, How notices are sent). Locks and reads the
 * notice; nothing comes back when it is no longer waiting, so a second
 * runner sends nothing. Builds the template variables, sends, and records
 * the result. A temporary failure throws so the queue tries again; a
 * permanent one, or the last try, marks the notice failed and ends the job.
 * Logs only the notice id, the kind and the reason.
 */
export async function runSendNotice(job: Job): Promise<void> {
  const noticeId = job.record_id;
  if (noticeId === null) {
    throw new Error("job_without_record");
  }

  const { data, error } = await api().rpc("system_prepare_notice", {
    notice_id: noticeId,
  });
  if (error) {
    throw new Error(`prepare_notice_failed: ${error.code ?? ""}`);
  }
  if (data === null) {
    return;
  }
  const notice = preparedSchema.parse(data);

  const build = templateVariables(notice.template, notice.values, {
    locale: notice.locale,
    timeZone: notice.club_time_zone,
    currency: notice.currency,
    siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL,
    gameId: notice.game_id ?? undefined,
    bookingId: notice.booking_id ?? undefined,
    now: new Date(),
  });
  if (!build.ok) {
    logger.error("notify.values_unreadable", {
      notice_id: notice.notice_id,
      kind: notice.kind,
    });
    await markFailed(notice.notice_id, "unknown");
    return;
  }

  const result = await sendWhatsApp({
    noticeId: notice.notice_id,
    to: notice.phone,
    contentSid: notice.content_sid,
    variables: build.variables,
    statusCallback: siteLink(
      publicEnv.NEXT_PUBLIC_SITE_URL,
      `/api/twilio/status?notice=${notice.notice_id}`,
    ),
  });

  if (result.ok) {
    const { error: sentError } = await api().rpc("system_notice_sent", {
      notice_id: notice.notice_id,
      sid: result.sid,
    });
    if (sentError) {
      // The message went; the queue tries again and may send it twice
      // (spec 0001: at least once).
      throw new Error(`notice_sent_save: ${sentError.code ?? ""}`);
    }
    return;
  }

  if (result.permanent || job.tries >= LAST_TRY) {
    await markFailed(notice.notice_id, result.reason);
    return;
  }
  throw new Error(`send_failed: ${result.reason}`);
}
