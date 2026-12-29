"use server";

import { revalidatePath } from "next/cache";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { trackEvent } from "@/lib/track";
import {
  saveCancelSettingsSchema,
  type SaveCancelSettingsInput,
} from "./schemas";

/** The activity row a write recorded, or undefined when it changed nothing (spec 0007). */
function activityIdOf(data: unknown): string | undefined {
  const id =
    typeof data === "object" && data !== null && "activity_id" in data
      ? String((data as Record<string, unknown>).activity_id)
      : "";
  return id === "" || id === "null" ? undefined : id;
}

/**
 * Saves the club's cancel rules (spec 0011, AC-32), owner only: the free
 * leaving hours a new game starts with, the late rule and its percent, and
 * whether players may hand a spot to a friend. Only later games and later
 * drops use a new value.
 */
export async function saveCancelSettings(
  input: SaveCancelSettingsInput,
): Promise<ActionResult<{ readonly activityId: string | undefined }>> {
  const parsed = saveCancelSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("save_cancel_settings", {
    request_id: parsed.data.requestId,
    cancel_hours: parsed.data.settings.cancelHours,
    late_rule: parsed.data.settings.lateRule,
    late_part_percent: parsed.data.settings.latePartPercent,
    hand_over_on: parsed.data.settings.handOverOn,
  });
  if (error) {
    return failFromDatabase(error, "saveCancelSettings");
  }
  trackEvent("cancel_settings_saved");
  revalidatePath("/admin/settings/payments");
  return ok({ activityId: activityIdOf(data) });
}
