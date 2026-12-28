import { z } from "zod";

/** Notices a page of /notices holds (AC-16). */
export const NOTICE_PAGE_SIZE = 30;

/** Where the next page starts: the last row's time and id. */
export const noticeCursorSchema = z.object({
  createdAt: z.iso.datetime({ offset: true }),
  id: z.uuid(),
});

export type NoticeCursor = z.infer<typeof noticeCursorSchema>;

/** Load the page after a cursor, for "Show more". */
export const showMoreNoticesSchema = z.object({
  cursor: noticeCursorSchema,
});

export type ShowMoreNoticesInput = z.input<typeof showMoreNoticesSchema>;

/** Mark as read exactly the notices a page loaded (AC-16). */
export const markNoticesReadSchema = z.object({
  noticeIds: z.array(z.uuid()).min(1).max(NOTICE_PAGE_SIZE),
});

export type MarkNoticesReadInput = z.input<typeof markNoticesReadSchema>;

/** The Messages screen's two views: failed only (the default), or all (AC-21). */
export const MESSAGES_FILTERS = ["failed", "all"] as const;

export type MessagesFilter = (typeof MESSAGES_FILTERS)[number];

/** Load the next page of the Messages screen, for "Show more". */
export const showMoreMessagesSchema = z.object({
  filter: z.enum(MESSAGES_FILTERS),
  cursor: noticeCursorSchema,
});

export type ShowMoreMessagesInput = z.input<typeof showMoreMessagesSchema>;

/** Send a failed notice again (AC-21). */
export const retryNoticeSchema = z.object({
  requestId: z.uuid(),
  noticeId: z.uuid(),
});

export type RetryNoticeInput = z.input<typeof retryNoticeSchema>;

/** The two notice switches a player can turn off (AC-17). */
export const saveNoticeSwitchesSchema = z.object({
  remindGames: z.boolean(),
  notifyNextGame: z.boolean(),
});

export type SaveNoticeSwitchesInput = z.input<typeof saveNoticeSwitchesSchema>;

/** The saved state of the two notice switches. */
export type NoticeSwitches = z.output<typeof saveNoticeSwitchesSchema>;
