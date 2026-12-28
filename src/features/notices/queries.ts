import "server-only";
import { z } from "zod";
import { holdsPower } from "@/lib/auth/admin-gate";
import type { Caller } from "@/lib/auth/caller";
import {
  FAILURE_REASONS,
  NOTICE_KINDS,
  NOTICE_STATUSES,
  parseNoticeValues,
  type FailureReason,
  type NoticeKind,
  type NoticeStatus,
  type NoticeValues,
} from "@/lib/notify/kinds";
import { noticePath } from "@/lib/notify/links";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  NOTICE_PAGE_SIZE,
  type MessagesFilter,
  type NoticeCursor,
  type NoticeSettings,
  type NoticeSwitches,
} from "./schemas";

/** One notice, ready for the list. */
export type NoticeItem = {
  readonly id: string;
  readonly kind: NoticeKind;
  /** Undefined when the stored values do not parse: a plain line is shown. */
  readonly values: NoticeValues | undefined;
  /** The game or pay screen the notice links to. */
  readonly href: string;
  readonly status: NoticeStatus;
  /** ISO time a waiting WhatsApp copy is held until (quiet hours), else undefined. */
  readonly heldUntil: string | undefined;
  readonly read: boolean;
  /** ISO time with the database's full precision (the paging cursor uses it). */
  readonly createdAt: string;
};

/** A page of notices and where the next one starts. */
export type NoticePage = {
  readonly items: readonly NoticeItem[];
  readonly nextCursor: NoticeCursor | undefined;
};

const EMPTY_PAGE: NoticePage = { items: [], nextCursor: undefined };

const rowSchema = z.object({
  id: z.uuid(),
  kind: z.enum(NOTICE_KINDS),
  values: z.unknown(),
  game_id: z.uuid().nullable(),
  booking_id: z.uuid().nullable(),
  whatsapp_status: z.enum(NOTICE_STATUSES),
  send_after: z.string(),
  read_at: z.string().nullable(),
  created_at: z.string(),
});

function toItem(row: z.infer<typeof rowSchema>, now: number): NoticeItem {
  const values = parseNoticeValues(row.kind, row.values);
  return {
    id: row.id,
    kind: row.kind,
    values,
    href: noticePath({
      kind: row.kind,
      gameId: row.game_id ?? undefined,
      bookingId: row.booking_id ?? undefined,
      payable:
        values?.kind === "booking_received" ? values.values.payable : false,
    }),
    status: row.whatsapp_status,
    heldUntil:
      row.whatsapp_status === "waiting" && Date.parse(row.send_after) > now
        ? row.send_after
        : undefined,
    read: row.read_at !== null,
    createdAt: row.created_at,
  };
}

/**
 * The caller's notices, newest first, 30 a page (AC-16). Only notices the
 * caller receives; notices that became not needed or were replaced never
 * show. Empty for anyone who is not a signed in member.
 */
export async function listMyNotices(
  caller: Caller,
  cursor: NoticeCursor | undefined,
): Promise<NoticePage> {
  if (caller.kind !== "person") {
    return EMPTY_PAGE;
  }
  const { data, error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_list_my_notices", {
      viewer_person_id: caller.personId,
      club_id: caller.clubId,
      after_created_at: cursor?.createdAt,
      after_id: cursor?.id,
      max_rows: NOTICE_PAGE_SIZE + 1,
    });
  if (error) {
    throw new Error(`notices.list_failed: ${error.code}`);
  }
  const rows = z.array(rowSchema).parse(data ?? []);
  const now = Date.now();
  const items = rows.slice(0, NOTICE_PAGE_SIZE).map((row) => toItem(row, now));
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > NOTICE_PAGE_SIZE && last !== undefined
        ? { createdAt: last.createdAt, id: last.id }
        : undefined,
  };
}

/** How many of the caller's notices are unread, for the bell (AC-16). 0 for a visitor. */
export async function unreadNoticeCount(caller: Caller): Promise<number> {
  if (caller.kind !== "person") {
    return 0;
  }
  const { data, error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_unread_notice_count", {
      viewer_person_id: caller.personId,
      club_id: caller.clubId,
    });
  if (error) {
    throw new Error(`notices.unread_failed: ${error.code}`);
  }
  return z.number().int().nonnegative().parse(data);
}

/** One row of the owner's Messages screen (AC-21). */
export type MessageItem = {
  readonly id: string;
  /** The receiver's name in the club. */
  readonly displayName: string;
  /** The last 4 digits of the receiver's phone, never more (AC-26). */
  readonly last4: string | undefined;
  /** Set when the notice was about someone else, such as a guest. */
  readonly aboutName: string | undefined;
  readonly kind: NoticeKind;
  readonly status: NoticeStatus;
  readonly failureReason: FailureReason | undefined;
  /** ISO time a waiting notice is held until (quiet hours), else undefined. */
  readonly heldUntil: string | undefined;
  /** ISO time of the last status change: when it went, or failed. */
  readonly statusAt: string;
  readonly createdAt: string;
};

/** A page of the Messages screen and where the next one starts. */
export type MessagePage = {
  readonly items: readonly MessageItem[];
  readonly nextCursor: NoticeCursor | undefined;
};

const EMPTY_MESSAGES: MessagePage = { items: [], nextCursor: undefined };

const messageRowSchema = z.object({
  id: z.uuid(),
  display_name: z.string().nullable(),
  last4: z.string().nullable(),
  about_name: z.string().nullable(),
  kind: z.enum(NOTICE_KINDS),
  whatsapp_status: z.enum(NOTICE_STATUSES),
  failure_reason: z.enum(FAILURE_REASONS).nullable(),
  send_after: z.string(),
  status_at: z.string(),
  created_at: z.string(),
});

function toMessage(
  row: z.infer<typeof messageRowSchema>,
  now: number,
): MessageItem {
  return {
    id: row.id,
    displayName: row.display_name ?? "",
    last4: row.last4 ?? undefined,
    aboutName: row.about_name ?? undefined,
    kind: row.kind,
    status: row.whatsapp_status,
    failureReason: row.failure_reason ?? undefined,
    heldUntil:
      row.whatsapp_status === "waiting" && Date.parse(row.send_after) > now
        ? row.send_after
        : undefined,
    statusAt: row.status_at,
    createdAt: row.created_at,
  };
}

/** True when the caller may open the Messages screen: the owner, or a helper with players. Pure. */
export function mayReadMessages(caller: Caller): boolean {
  return caller.kind === "person" && holdsPower(caller, "players");
}

/**
 * The owner's Messages screen, newest first, 30 a page (AC-21): failed
 * notices, or all notices meant for WhatsApp. Postgres keeps only the rows
 * whose receiver the caller holds the players power over. Empty for anyone
 * without that power.
 */
export async function listMessages(
  caller: Caller,
  filter: MessagesFilter,
  cursor: NoticeCursor | undefined,
): Promise<MessagePage> {
  if (caller.kind !== "person" || !mayReadMessages(caller)) {
    return EMPTY_MESSAGES;
  }
  const { data, error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_list_messages", {
      viewer_person_id: caller.personId,
      club_id: caller.clubId,
      failed_only: filter === "failed",
      after_created_at: cursor?.createdAt,
      after_id: cursor?.id,
      max_rows: NOTICE_PAGE_SIZE + 1,
    });
  if (error) {
    throw new Error(`notices.messages_failed: ${error.code}`);
  }
  const rows = z.array(messageRowSchema).parse(data ?? []);
  const now = Date.now();
  const items = rows
    .slice(0, NOTICE_PAGE_SIZE)
    .map((row) => toMessage(row, now));
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > NOTICE_PAGE_SIZE && last !== undefined
        ? { createdAt: last.createdAt, id: last.id }
        : undefined,
  };
}

/** How many failed notices the caller may see, for the owner nav (AC-21). 0 without the players power. */
export async function failedNoticeCount(caller: Caller): Promise<number> {
  if (caller.kind !== "person" || !mayReadMessages(caller)) {
    return 0;
  }
  const { data, error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_failed_notice_count", {
      viewer_person_id: caller.personId,
      club_id: caller.clubId,
    });
  if (error) {
    throw new Error(`notices.failed_count_failed: ${error.code}`);
  }
  return z.number().int().nonnegative().parse(data);
}

const switchesRowSchema = z.object({
  remind_games: z.boolean(),
  notify_next_game: z.boolean(),
});

/**
 * The caller's two notice switches (AC-17), from their member row. Undefined
 * for anyone who is not a signed in member of the club.
 */
export async function noticeSwitches(
  caller: Caller,
): Promise<NoticeSwitches | undefined> {
  if (caller.kind !== "person") {
    return undefined;
  }
  const { data, error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_notice_switches", {
      viewer_person_id: caller.personId,
      club_id: caller.clubId,
    });
  if (error) {
    throw new Error(`notices.switches_failed: ${error.code}`);
  }
  if (data === null) {
    return undefined;
  }
  const row = switchesRowSchema.parse(data);
  return {
    remindGames: row.remind_games,
    notifyNextGame: row.notify_next_game,
  };
}

/** The Remind unpaid button's state for one game (AC-12). */
export type UnpaidReminderState = {
  /** How many were reminded today (local day). */
  readonly remindedToday: number;
  /** ISO time of today's tap, when there was one. */
  readonly at: string | undefined;
  /** ISO time the WhatsApp copies go, when quiet hours still hold them. */
  readonly heldUntil: string | undefined;
  /** False once used today, or for a cancelled game. */
  readonly canRemind: boolean;
};

const reminderStateSchema = z.object({
  reminded_today: z.number().int().nonnegative(),
  at: z.string().nullable(),
  send_after: z.string().nullable(),
  can_remind: z.boolean(),
});

/** True when the caller may use Remind unpaid: the owner, or a helper with payments. Pure. */
export function mayRemindUnpaid(caller: Caller): boolean {
  return caller.kind === "person" && holdsPower(caller, "payments");
}

/**
 * The Remind unpaid state of a game (AC-12): how many were reminded today
 * and when, and whether the button can be used. Undefined for anyone who
 * may not use it, or a game outside the club.
 */
export async function unpaidReminderState(
  caller: Caller,
  gameId: string,
): Promise<UnpaidReminderState | undefined> {
  if (caller.kind !== "person" || !mayRemindUnpaid(caller)) {
    return undefined;
  }
  const { data, error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_unpaid_reminder_state", {
      viewer_person_id: caller.personId,
      game_id: gameId,
    });
  if (error) {
    throw new Error(`notices.reminder_state_failed: ${error.code}`);
  }
  if (data === null) {
    return undefined;
  }
  const row = reminderStateSchema.parse(data);
  return {
    remindedToday: row.reminded_today,
    at: row.at ?? undefined,
    heldUntil:
      row.send_after !== null && Date.parse(row.send_after) > Date.now()
        ? row.send_after
        : undefined,
    canRemind: row.can_remind,
  };
}

const settingsRowSchema = z.object({
  game_reminder_hours: z.number().int(),
  chase_every_days: z.number().int(),
  quiet_start: z.string().regex(/^\d{2}:\d{2}/),
  quiet_end: z.string().regex(/^\d{2}:\d{2}/),
});

/**
 * The club's notice settings (AC-23): reminder hours, chase repeat and quiet
 * hours as "HH:MM". Undefined for anyone but an active owner.
 */
export async function noticeSettings(
  caller: Caller,
): Promise<NoticeSettings | undefined> {
  if (
    caller.kind !== "person" ||
    caller.role !== "owner" ||
    caller.status !== "active"
  ) {
    return undefined;
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("clubs")
    .select("game_reminder_hours, chase_every_days, quiet_start, quiet_end")
    .eq("id", caller.clubId)
    .single();
  if (error) {
    throw new Error(`notices.settings_failed: ${error.code}`);
  }
  const row = settingsRowSchema.parse(data);
  return {
    gameReminderHours: row.game_reminder_hours,
    chaseEveryDays: row.chase_every_days,
    quietStart: row.quiet_start.slice(0, 5),
    quietEnd: row.quiet_end.slice(0, 5),
  };
}
