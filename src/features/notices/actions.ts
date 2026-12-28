"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCaller } from "@/lib/auth/caller";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { trackEvent } from "@/lib/track";
import {
  listMessages,
  listMyNotices,
  mayReadMessages,
  type MessagePage,
  type NoticePage,
} from "./queries";
import {
  markNoticesReadSchema,
  retryNoticeSchema,
  saveNoticeSwitchesSchema,
  showMoreMessagesSchema,
  showMoreNoticesSchema,
  type MarkNoticesReadInput,
  type NoticeSwitches,
  type RetryNoticeInput,
  type SaveNoticeSwitchesInput,
  type ShowMoreMessagesInput,
  type ShowMoreNoticesInput,
} from "./schemas";

/**
 * Marks as read exactly the notices a page loaded, the caller's own only
 * (AC-16), so a notice that arrives during the visit stays unread. Safe to
 * repeat. The bell reads its count again.
 */
export async function markNoticesRead(
  input: MarkNoticesReadInput,
): Promise<ActionResult<{ readonly count: number }>> {
  const parsed = markNoticesReadSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if ((await getCaller()).kind !== "person") {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("mark_notices_read", {
    notice_ids: parsed.data.noticeIds,
  });
  if (error) {
    return failFromDatabase(error, "markNoticesRead");
  }
  revalidatePath("/", "layout");
  return ok({ count: z.number().int().nonnegative().parse(data) });
}

/** The next page of the caller's notices, for "Show more" (AC-16). */
export async function showMoreNotices(
  input: ShowMoreNoticesInput,
): Promise<ActionResult<NoticePage>> {
  const parsed = showMoreNoticesSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  const caller = await getCaller();
  if (caller.kind !== "person") {
    return fail("not_signed_in");
  }
  return ok(await listMyNotices(caller, parsed.data.cursor));
}

/** The next page of the owner's Messages screen, for "Show more" (AC-21). */
export async function showMoreMessages(
  input: ShowMoreMessagesInput,
): Promise<ActionResult<MessagePage>> {
  const parsed = showMoreMessagesSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  const caller = await getCaller();
  if (caller.kind !== "person") {
    return fail("not_signed_in");
  }
  if (!mayReadMessages(caller)) {
    return fail("not_allowed");
  }
  return ok(await listMessages(caller, parsed.data.filter, parsed.data.cursor));
}

const activityResultSchema = z.object({ activity_id: z.uuid() });

/**
 * Sends a failed notice again (AC-21): the owner, or a helper with the
 * players power over its receiver. Postgres locks the row, so a double tap
 * sends once and the second gets notice_not_failed. Recorded as
 * notice_retried.
 */
export async function retryNotice(
  input: RetryNoticeInput,
): Promise<ActionResult<{ readonly activityId: string }>> {
  const parsed = retryNoticeSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("retry_notice", {
    request_id: parsed.data.requestId,
    notice_id: parsed.data.noticeId,
  });
  if (error) {
    const result = failFromDatabase(error, "retryNotice");
    if (!result.ok) {
      trackEvent("notice_retry_refused", { error: result.error });
    }
    return result;
  }
  trackEvent("notice_retried");
  revalidatePath("/admin", "layout");
  return ok({ activityId: activityResultSchema.parse(data).activity_id });
}

const switchesResultSchema = z.object({
  remind_games: z.boolean(),
  notify_next_game: z.boolean(),
});

/**
 * Saves the caller's two notice switches (AC-17): game reminders and "next
 * week's game is open". A kind switched off still shows in the app and is
 * not sent by WhatsApp. A setting, safe to repeat, not recorded.
 */
export async function saveNoticeSwitches(
  input: SaveNoticeSwitchesInput,
): Promise<ActionResult<NoticeSwitches>> {
  const parsed = saveNoticeSwitchesSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("save_notice_switches", {
    remind_games: parsed.data.remindGames,
    notify_next_game: parsed.data.notifyNextGame,
  });
  if (error) {
    return failFromDatabase(error, "saveNoticeSwitches");
  }
  trackEvent("notice_switches_saved");
  revalidatePath("/notices");
  const saved = switchesResultSchema.parse(data);
  return ok({
    remindGames: saved.remind_games,
    notifyNextGame: saved.notify_next_game,
  });
}
