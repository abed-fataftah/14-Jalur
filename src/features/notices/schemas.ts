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
