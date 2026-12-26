"use server";

import { revalidatePath } from "next/cache";
import { getCaller } from "@/lib/auth/caller";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { trackEvent } from "@/lib/track";
import { listActivity, type ActivityPage } from "./queries";
import {
  showMoreActivitySchema,
  undoActivitySchema,
  type ShowMoreActivityInput,
  type UndoActivityInput,
} from "./schemas";

/** An undo's result: the new undo row, and the row it undid. */
export type ActivityUndone = {
  readonly undoActivityId: string;
  readonly activityId: string;
};

function text(data: unknown, key: string): string {
  return typeof data === "object" && data !== null && key in data
    ? String((data as Record<string, unknown>)[key])
    : "";
}

/**
 * Undoes one recorded change (spec 0007, AC-6 to AC-11): Postgres checks
 * the power the original needed and that nothing changed since, runs the
 * opposite step, and records an undo row. A refusal comes back as a named
 * error. The request id is made when the confirm opens, so Retry undoes once.
 */
export async function undoActivity(
  input: UndoActivityInput,
): Promise<ActionResult<ActivityUndone>> {
  const parsed = undoActivitySchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if ((await getCaller()).kind !== "person") {
    trackEvent("activity_undo_refused", { error: "not_signed_in" });
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("undo_activity", {
    request_id: parsed.data.requestId,
    activity_id: parsed.data.activityId,
    reason:
      parsed.data.reason === undefined || parsed.data.reason === ""
        ? undefined
        : parsed.data.reason,
  });
  if (error) {
    const failed = failFromDatabase(error, "undoActivity");
    trackEvent("activity_undo_refused", {
      error: failed.ok ? "unknown" : failed.error,
    });
    return failed;
  }

  trackEvent("activity_undone");
  // An undo can touch a game, a player and the record: refresh them all.
  revalidatePath("/", "layout");
  return ok({
    undoActivityId: text(data, "undo_activity_id"),
    activityId: text(data, "activity_id"),
  });
}

/**
 * The next page of the record for "Show more" (AC-4). The same read as the
 * page: Postgres decides which rows the caller may see.
 */
export async function showMoreActivity(
  input: ShowMoreActivityInput,
): Promise<ActionResult<ActivityPage>> {
  const parsed = showMoreActivitySchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  const caller = await getCaller();
  if (caller.kind !== "person") {
    return fail("not_signed_in");
  }
  return ok(await listActivity(caller, parsed.data.filter, parsed.data.cursor));
}
