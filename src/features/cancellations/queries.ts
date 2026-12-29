import "server-only";
import { z } from "zod";
import type { Caller } from "@/lib/auth/caller";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  LATE_RULES,
  recordPageSchema,
  type CancelSettings,
  type LateRule,
} from "./schemas";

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

// ---------------------------------------------------------------------------
// The player record (AC-13, AC-14)
// ---------------------------------------------------------------------------

/** The four lists of a player record. */
export const RECORD_LISTS = [
  "no_shows",
  "late_drops",
  "late_payments",
  "played",
] as const;

export type RecordList = (typeof RECORD_LISTS)[number];

/** One game behind a count. */
export type RecordGame = {
  readonly gameId: string;
  /** The typed name; undefined means the automatic one. */
  readonly name: string | undefined;
  readonly startsAt: string;
  readonly playersPerSide: number;
  /** A late drop someone refilled, so it no longer owes. */
  readonly refilled: boolean;
  /** A late drop or no show that was let off. */
  readonly letOff: boolean;
  /** A late payment still not paid. */
  readonly stillOpen: boolean;
};

/** One list: the count in the last 6 months, all time, and its games. */
export type RecordSection = {
  readonly recent: number;
  readonly all: number;
  /** An older page has more games. */
  readonly more: boolean;
  readonly games: readonly RecordGame[];
};

/** A player record (AC-13): the person and each list. */
export type PlayerRecord = {
  readonly displayName: string;
  readonly page: number;
  readonly lists: Readonly<Record<RecordList, RecordSection>>;
};

const sectionSchema = z.object({
  recent: z.number().int(),
  all: z.number().int(),
  more: z.boolean(),
  games: z.array(
    z.object({
      game_id: z.uuid(),
      name: z.string().optional(),
      starts_at: z.string(),
      players_per_side: z.number().int(),
      refilled: z.boolean().optional(),
      let_off: z.boolean().optional(),
      still_open: z.boolean().optional(),
    }),
  ),
});

const recordSchema = z.object({
  display_name: z.string().nullable().optional(),
  page: z.number().int(),
  lists: z.object({
    no_shows: sectionSchema,
    late_drops: sectionSchema,
    late_payments: sectionSchema,
    played: sectionSchema,
  }),
});

function toSection(section: z.infer<typeof sectionSchema>): RecordSection {
  return {
    recent: section.recent,
    all: section.all,
    more: section.more,
    games: section.games.map((game) => ({
      gameId: game.game_id,
      name: game.name,
      startsAt: game.starts_at,
      playersPerSide: game.players_per_side,
      refilled: game.refilled === true,
      letOff: game.let_off === true,
      stillOpen: game.still_open === true,
    })),
  };
}

function toRecord(data: unknown): PlayerRecord {
  const parsed = recordSchema.parse(data);
  return {
    displayName: parsed.display_name ?? "",
    page: parsed.page,
    lists: {
      no_shows: toSection(parsed.lists.no_shows),
      late_drops: toSection(parsed.lists.late_drops),
      late_payments: toSection(parsed.lists.late_payments),
      played: toSection(parsed.lists.played),
    },
  };
}

/**
 * One player's record by member id (AC-13): no shows, late drops, late
 * payments and games played, for the last 6 months and all time, 30 games a
 * page. Only the owner and helpers with bookings may read it; undefined for
 * anyone else and for no such member.
 */
export async function getPlayerRecord(
  caller: Caller,
  memberId: string,
  page: number,
): Promise<PlayerRecord | undefined> {
  if (caller.kind !== "person" || !recordPageSchema.safeParse(page).success) {
    return undefined;
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("player_record", {
    member_id: memberId,
    page,
  });
  if (error) {
    if (error.code === "P0001") {
      return undefined;
    }
    throw new Error(`cancellations.record_failed: ${error.code}`);
  }
  return toRecord(data);
}

/** The caller's own record (AC-14), or undefined for a visitor. */
export async function getMyRecord(
  caller: Caller,
  page: number,
): Promise<PlayerRecord | undefined> {
  if (caller.kind !== "person" || !recordPageSchema.safeParse(page).success) {
    return undefined;
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("my_record", { page });
  if (error) {
    if (error.code === "P0001") {
      return undefined;
    }
    throw new Error(`cancellations.my_record_failed: ${error.code}`);
  }
  return toRecord(data);
}
