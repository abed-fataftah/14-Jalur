"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCaller } from "@/lib/auth/caller";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { listMyNotices, type NoticePage } from "./queries";
import {
  markNoticesReadSchema,
  showMoreNoticesSchema,
  type MarkNoticesReadInput,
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
