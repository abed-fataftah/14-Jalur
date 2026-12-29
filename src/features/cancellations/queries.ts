import "server-only";
import { z } from "zod";
import type { Caller } from "@/lib/auth/caller";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { LATE_RULES, type CancelSettings, type LateRule } from "./schemas";

/** The caller's own booking as leaving sees it (spec 0011, AC-2, AC-4). */
export type MyLeave = {
  readonly bookingId: string;
  /** Until this moment leaving is free. */
  readonly freeUntil: string;
  /** Leaving now is a late drop, by the database clock when this was read. */
  readonly late: boolean;
  /** What the booking was charged; 0 on a free game. */
  readonly chargedSen: number;
  /** What a late drop now would leave owed under the club's rule. */
  readonly lateOwesSen: number;
};

/** What the game page shows about leaving, for anyone (AC-2). */
export type LeaveTerms = {
  readonly cancelHours: number;
  readonly cutoff: string;
  /**
   * When free leaving would end if the caller booked now. Undefined for a
   * visitor once the cutoff has passed: then it is 30 minutes after booking.
   */
  readonly freeUntilIfBooked: string | undefined;
  readonly lateRule: LateRule;
  readonly latePartPercent: number;
  readonly mine: MyLeave | undefined;
};

const termsSchema = z.object({
  cancel_hours: z.number().int(),
  cutoff: z.string(),
  free_until_if_booked: z.string().nullable(),
  late_rule: z.enum(LATE_RULES),
  late_part_percent: z.number().int(),
  mine: z
    .object({
      booking_id: z.string(),
      free_until: z.string(),
      late: z.boolean(),
      charged_sen: z.number().int(),
      late_owes_sen: z.number().int(),
    })
    .nullable(),
});

function api() {
  return createSupabaseAdminClient().schema("api");
}

/**
 * The leaving terms of one game for its page (AC-2, AC-4): the cutoff, the
 * free until time the caller would get by booking now, and for a booked
 * caller their own free until time, whether leaving now is late and what
 * they would owe. Postgres works these out on its own clock. Undefined when
 * there is no such game.
 */
export async function getLeaveTerms(
  caller: Caller,
  gameId: string,
): Promise<LeaveTerms | undefined> {
  const { data, error } = await api().rpc("system_leave_terms", {
    // A visitor has no person; the function reads null as "nobody".
    viewer_person_id: (caller.kind === "person"
      ? caller.personId
      : null) as string,
    game_id: gameId,
  });
  if (error) {
    throw new Error(`cancellations.terms_failed: ${error.code}`);
  }
  if (data === null) {
    return undefined;
  }
  const terms = termsSchema.parse(data);
  return {
    cancelHours: terms.cancel_hours,
    cutoff: terms.cutoff,
    freeUntilIfBooked: terms.free_until_if_booked ?? undefined,
    lateRule: terms.late_rule,
    latePartPercent: terms.late_part_percent,
    mine:
      terms.mine === null
        ? undefined
        : {
            bookingId: terms.mine.booking_id,
            freeUntil: terms.mine.free_until,
            late: terms.mine.late,
            chargedSen: terms.mine.charged_sen,
            lateOwesSen: terms.mine.late_owes_sen,
          },
  };
}

/**
 * The club's cancel rules for the owner's settings screen (AC-32), or
 * undefined for anyone else.
 */
export async function cancelSettings(
  caller: Caller,
): Promise<CancelSettings | undefined> {
  if (
    caller.kind !== "person" ||
    caller.role !== "owner" ||
    caller.status !== "active"
  ) {
    return undefined;
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("clubs")
    .select("cancel_hours, late_rule, late_part_percent, hand_over_on")
    .eq("id", caller.clubId)
    .single();
  if (error) {
    throw new Error(`cancellations.settings_failed: ${error.code}`);
  }
  return {
    cancelHours: data.cancel_hours,
    lateRule: z.enum(LATE_RULES).parse(data.late_rule),
    latePartPercent: data.late_part_percent,
    handOverOn: data.hand_over_on,
  };
}

/** The club's cutoff in hours, which a new game starts with (AC-1). */
export async function clubCancelHours(clubId: string): Promise<number> {
  const { data, error } = await createSupabaseAdminClient()
    .from("clubs")
    .select("cancel_hours")
    .eq("id", clubId)
    .single();
  if (error) {
    throw new Error(`cancellations.club_hours_failed: ${error.code}`);
  }
  return data.cancel_hours;
}
