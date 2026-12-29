import type { NoticeKind } from "./kinds";

/** The ids a notice points at, enough to pick the screen it links to. */
export type NoticeTarget = {
  readonly kind: NoticeKind;
  readonly gameId: string | undefined;
  readonly bookingId: string | undefined;
  /** booking_received: something is still owed on the booking. */
  readonly payable: boolean;
};

/**
 * The app path a notice links to (spec 0009, Value sourcing "links"): the
 * pay screen when the notice is about money still owed on a booking, else
 * the game page, else the notices list. Pure.
 */
export function noticePath(target: NoticeTarget): string {
  switch (target.kind) {
    case "booking_received":
      if (target.payable && target.bookingId !== undefined) {
        return `/pay?booking=${target.bookingId}`;
      }
      return target.gameId === undefined ? "/notices" : `/g/${target.gameId}`;
    case "unpaid_reminder":
    case "receipt_rejected":
      return target.bookingId === undefined
        ? "/pay"
        : `/pay?booking=${target.bookingId}`;
    case "payment_overdue":
    case "block_warning":
      return "/me/money";
    case "receipt_approved":
      return "/me/money";
    case "booking_moved":
    case "booking_removed":
    case "game_changed":
    case "game_cancelled":
    case "game_reminder":
    case "next_game_open":
    case "hold_expired":
    case "waitlist_offer":
    case "waitlist_rush":
    case "waitlist_withdrawn":
    case "waitlist_removed":
    case "waitlist_not_filled":
    case "handover_offered":
    case "handover_answered":
      return target.gameId === undefined ? "/notices" : `/g/${target.gameId}`;
  }
}

/** The full link for a message: the site address plus the path. Pure. */
export function siteLink(siteUrl: string, path: string): string {
  return `${siteUrl.replace(/\/+$/, "")}${path}`;
}
