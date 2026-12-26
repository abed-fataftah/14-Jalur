import { z } from "zod";

/** The longest reason an undo may carry, after trimming. */
export const MAX_REASON = 200;

/**
 * Undo one recorded change (spec 0007, AC-6 to AC-12). The request id is
 * made when the confirm opens and sent again by Retry, so a retry undoes
 * once. The reason is optional here; Postgres requires it for money.
 */
export const undoActivitySchema = z.object({
  requestId: z.uuid(),
  activityId: z.uuid(),
  reason: z.string().trim().max(MAX_REASON).optional(),
});

export type UndoActivityInput = z.input<typeof undoActivitySchema>;

/** Which part of the record a filter reads. Mirrors the read's filters. */
export const activityFilterSchema = z.object({
  gameId: z.uuid().optional(),
});

export type ActivityFilter = z.infer<typeof activityFilterSchema>;

/** Where the next page starts: the last row's time and id. */
export const activityCursorSchema = z.object({
  createdAt: z.iso.datetime({ offset: true }),
  id: z.uuid(),
});

export type ActivityCursor = z.infer<typeof activityCursorSchema>;

/** Load the page after a cursor, for "Show more" (AC-4). */
export const showMoreActivitySchema = z.object({
  filter: activityFilterSchema,
  cursor: activityCursorSchema,
});

export type ShowMoreActivityInput = z.input<typeof showMoreActivitySchema>;

// ---------------------------------------------------------------------------
// The shapes of before and after, one schema per action (AC-15). A row whose
// shape fails to parse shows "A change that can not be shown".
// ---------------------------------------------------------------------------

const slot = z.number().int().min(1);

const bookingPlaced = z.object({
  after: z.object({
    slot_no: slot,
    charge_id: z.uuid().optional(),
    amount_sen: z.number().int().min(0).optional(),
    walk_up_created: z.boolean(),
  }),
});

const bookingMoved = z.object({
  before: z.object({ slot_no: slot }),
  after: z.object({ slot_no: slot }),
});

const bookingSwapped = z.object({
  before: z.object({
    slot_no: slot,
    other_booking_id: z.uuid(),
    other_person_id: z.uuid(),
    other_slot_no: slot,
  }),
  after: z.object({ slot_no: slot, other_slot_no: slot }),
});

const bookingEnded = z.object({
  before: z.object({ slot_no: slot }),
  after: z.object({
    status: z.enum(["removed", "cancelled"]),
    reversed_charge_id: z.uuid().optional(),
    amount_sen: z.number().int().min(0).optional(),
  }),
});

/** A change the record can put into words. */
export type ActivityChange =
  | {
      readonly action: "booking_placed";
      readonly slotNo: number;
      readonly walkUpCreated: boolean;
    }
  | {
      readonly action: "booking_moved";
      readonly fromSlot: number;
      readonly toSlot: number;
    }
  | {
      readonly action: "booking_swapped";
      /** Where the booking's person was, and the other person's spot. */
      readonly slotNo: number;
      readonly otherSlotNo: number;
      readonly otherPersonId: string;
    }
  | {
      readonly action: "booking_ended";
      readonly slotNo: number;
      readonly status: "removed" | "cancelled";
    }
  | {
      readonly action: "undo";
      /** The change this row undid, or undefined when it can't be shown. */
      readonly original: ActivityChange | undefined;
    };

/** Every action the record knows. */
export const ACTIVITY_ACTIONS = [
  "booking_placed",
  "booking_moved",
  "booking_swapped",
  "booking_ended",
  "game_created",
  "game_updated",
  "game_cancelled",
  "series_stopped",
  "game_opened",
  "field_added",
  "charge_added",
  "charge_reversed",
  "payment_recorded",
  "payment_reversed",
  "role_changed",
  "powers_changed",
  "phone_moved",
  "people_merged",
  "merge_undone",
  "member_joined",
  "undo",
] as const;

export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

/** The actions whose undo needs a reason (money, AC-8). */
export const MONEY_ACTIONS: readonly ActivityAction[] = [
  "charge_added",
  "payment_recorded",
];

/**
 * One row's action and shapes as a typed change, or undefined when the
 * shape does not parse or the action has no words yet. An undo row is
 * parsed with its original's action and shapes. Pure.
 */
export function toActivityChange(
  action: string,
  before: unknown,
  after: unknown,
  original:
    | {
        readonly action: string;
        readonly before: unknown;
        readonly after: unknown;
      }
    | undefined,
): ActivityChange | undefined {
  switch (action) {
    case "booking_placed": {
      const shape = bookingPlaced.safeParse({ after });
      return shape.success
        ? {
            action: "booking_placed",
            slotNo: shape.data.after.slot_no,
            walkUpCreated: shape.data.after.walk_up_created,
          }
        : undefined;
    }
    case "booking_moved": {
      const shape = bookingMoved.safeParse({ before, after });
      return shape.success
        ? {
            action: "booking_moved",
            fromSlot: shape.data.before.slot_no,
            toSlot: shape.data.after.slot_no,
          }
        : undefined;
    }
    case "booking_swapped": {
      const shape = bookingSwapped.safeParse({ before, after });
      return shape.success
        ? {
            action: "booking_swapped",
            slotNo: shape.data.before.slot_no,
            otherSlotNo: shape.data.before.other_slot_no,
            otherPersonId: shape.data.before.other_person_id,
          }
        : undefined;
    }
    case "booking_ended": {
      const shape = bookingEnded.safeParse({ before, after });
      return shape.success
        ? {
            action: "booking_ended",
            slotNo: shape.data.before.slot_no,
            status: shape.data.after.status,
          }
        : undefined;
    }
    case "undo":
      return {
        action: "undo",
        original:
          original === undefined || original.action === "undo"
            ? undefined
            : toActivityChange(
                original.action,
                original.before,
                original.after,
                undefined,
              ),
      };
    default:
      return undefined;
  }
}
