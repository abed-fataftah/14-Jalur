import "server-only";
import { z } from "zod";
import type { Caller } from "@/lib/auth/caller";
import {
  NOTICE_KINDS,
  NOTICE_STATUSES,
  parseNoticeValues,
  type NoticeKind,
  type NoticeStatus,
  type NoticeValues,
} from "@/lib/notify/kinds";
import { noticePath } from "@/lib/notify/links";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { NOTICE_PAGE_SIZE, type NoticeCursor } from "./schemas";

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
