import { z } from "zod";
import { POWERS, type Power } from "@/lib/auth/roles";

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

/** The areas of the record, in the order the feed filter shows them. */
export const ACTIVITY_AREAS = [
  "bookings",
  "games",
  "payments",
  "cash",
  "players",
  "owner",
] as const;

export type ActivityArea = (typeof ACTIVITY_AREAS)[number];

/** Who did a change, for the feed filter: a person, the system, or before records began. */
export const activityActorFilterSchema = z.union([
  z.uuid(),
  z.enum(["system", "unknown"]),
]);

/**
 * Which part of the record a filter reads. Mirrors the read's filters: one
 * game, one person's merge family, one area, who did it (AC-4, AC-5).
 */
export const activityFilterSchema = z.object({
  gameId: z.uuid().optional(),
  familyPersonId: z.uuid().optional(),
  area: z.enum(ACTIVITY_AREAS).optional(),
  actor: activityActorFilterSchema.optional(),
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

/** A name or the last digits typed in the feed's who filter. */
export const searchActorsSchema = z.object({
  search: z.string().trim().min(1).max(40),
});

export type SearchActorsInput = z.input<typeof searchActorsSchema>;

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

/** The game columns an edit can change, in the order a sentence names them. */
export const GAME_COLUMNS = [
  "price_sen",
  "starts_at",
  "duration_minutes",
  "field_id",
  "players_per_side",
  "formation",
  "player_limit",
  "field_cost_sen",
  "positions_matter",
  "name",
  "keepers_open_hours",
] as const;

export type GameColumn = (typeof GAME_COLUMNS)[number];

const SERIES_CHANGES = ["started", "stopped", "rewritten"] as const;

const gameCreated = z.object({
  after: z.object({
    starts_at: z.string(),
    field_id: z.uuid(),
    players_per_side: z.number().int(),
    price_sen: z.number().int().min(0),
    player_limit: z.number().int(),
    weekly: z.boolean(),
  }),
});

const gameUpdated = z.object({
  before: z.record(z.string(), z.unknown()),
  after: z.object({
    moved: z
      .array(
        z.object({
          booking_id: z.uuid(),
          person_id: z.uuid(),
          from_slot: slot,
          to_slot: slot,
        }),
      )
      .optional(),
    series: z.enum(SERIES_CHANGES).optional(),
  }),
});

const gameCancelled = z.object({
  after: z.object({
    status: z.literal("cancelled"),
    series_stopped: z.boolean(),
  }),
});

const seriesStopped = z.object({ after: z.object({ series_id: z.uuid() }) });

const gameOpened = z.object({
  after: z.object({ series_id: z.uuid(), starts_at: z.string() }),
});

const fieldAdded = z.object({ after: z.object({ field_id: z.uuid() }) });

const powerList = z.array(z.enum(POWERS));

const roleChanged = z.object({
  before: z.object({
    role: z.enum(["player", "helper", "owner"]),
    powers: powerList,
  }),
  after: z.object({
    role: z.enum(["player", "helper", "owner"]),
    powers: powerList,
  }),
});

const powersChanged = z.object({
  before: z.object({ powers: powerList }),
  after: z.object({ powers: powerList }),
});

const last4 = z.string().regex(/^[0-9]{1,4}$/);

const phoneMoved = z.object({
  before: z.object({ last4: last4.nullable() }),
  after: z.object({ last4 }),
});

const peopleMerged = z.object({
  after: z.object({
    merge_id: z.uuid(),
    keep_person_id: z.uuid(),
    merged_person_id: z.uuid(),
  }),
});

const mergeUndone = z.object({ after: z.object({ merge_id: z.uuid() }) });

const memberJoined = z.object({
  after: z.object({ member_kind: z.string(), claimed: z.boolean() }),
});

/** A change the record can put into words. */
export type ActivityChange =
  | {
      readonly action: "game_created";
      readonly weekly: boolean;
    }
  | {
      readonly action: "game_updated";
      /** The changed columns, in sentence order. */
      readonly columns: readonly GameColumn[];
      /** How many bookings the reshape moved. */
      readonly moved: number;
      readonly series: (typeof SERIES_CHANGES)[number] | undefined;
    }
  | {
      readonly action: "game_cancelled";
      readonly seriesStopped: boolean;
    }
  | { readonly action: "series_stopped" }
  | { readonly action: "game_opened" }
  | { readonly action: "field_added" }
  | {
      readonly action: "role_changed";
      /** The role the change gave. */
      readonly role: "player" | "helper" | "owner";
    }
  | {
      readonly action: "powers_changed";
      readonly powers: readonly Power[];
    }
  | {
      readonly action: "phone_moved";
      /** The last 4 digits of the new number. */
      readonly last4: string;
    }
  | {
      readonly action: "people_merged";
      readonly keepPersonId: string;
      readonly mergedPersonId: string;
    }
  | { readonly action: "merge_undone" }
  | {
      readonly action: "member_joined";
      /** True when the sign up took over a record that already existed. */
      readonly claimed: boolean;
    }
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
    case "game_created": {
      const shape = gameCreated.safeParse({ after });
      return shape.success
        ? { action: "game_created", weekly: shape.data.after.weekly }
        : undefined;
    }
    case "game_updated": {
      const shape = gameUpdated.safeParse({ before, after });
      return shape.success
        ? {
            action: "game_updated",
            columns: GAME_COLUMNS.filter(
              (column) => column in shape.data.before,
            ),
            moved: shape.data.after.moved?.length ?? 0,
            series: shape.data.after.series,
          }
        : undefined;
    }
    case "game_cancelled": {
      const shape = gameCancelled.safeParse({ after });
      return shape.success
        ? {
            action: "game_cancelled",
            seriesStopped: shape.data.after.series_stopped,
          }
        : undefined;
    }
    case "series_stopped":
      return seriesStopped.safeParse({ after }).success
        ? { action: "series_stopped" }
        : undefined;
    case "game_opened":
      return gameOpened.safeParse({ after }).success
        ? { action: "game_opened" }
        : undefined;
    case "field_added":
      return fieldAdded.safeParse({ after }).success
        ? { action: "field_added" }
        : undefined;
    case "role_changed": {
      const shape = roleChanged.safeParse({ before, after });
      return shape.success
        ? { action: "role_changed", role: shape.data.after.role }
        : undefined;
    }
    case "powers_changed": {
      const shape = powersChanged.safeParse({ before, after });
      return shape.success
        ? { action: "powers_changed", powers: shape.data.after.powers }
        : undefined;
    }
    case "phone_moved": {
      const shape = phoneMoved.safeParse({ before, after });
      return shape.success
        ? { action: "phone_moved", last4: shape.data.after.last4 }
        : undefined;
    }
    case "people_merged": {
      const shape = peopleMerged.safeParse({ after });
      return shape.success
        ? {
            action: "people_merged",
            keepPersonId: shape.data.after.keep_person_id,
            mergedPersonId: shape.data.after.merged_person_id,
          }
        : undefined;
    }
    case "merge_undone":
      return mergeUndone.safeParse({ after }).success
        ? { action: "merge_undone" }
        : undefined;
    case "member_joined": {
      const shape = memberJoined.safeParse({ after });
      return shape.success
        ? { action: "member_joined", claimed: shape.data.after.claimed }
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
