import { z } from "zod";
import { REJECT_REASONS, type RejectReason } from "@/features/payments/schemas";
import { POWERS, type Power } from "@/lib/auth/roles";
import { NOTICE_KINDS, type NoticeKind } from "@/lib/notify/kinds";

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

// An imported row (AC-13) has an empty before and may lack keys the
// history did not keep; its action's imported schema accepts that shape.

const slot = z.number().int().min(1);
const sen = z.number().int().min(0);

const bookingPlacedAfter = z.object({
  slot_no: slot,
  charge_id: z.uuid().optional(),
  amount_sen: sen.optional(),
  walk_up_created: z.boolean(),
  from_waitlist: z.literal(true).optional(),
});

const bookingPlaced = z.object({ after: bookingPlacedAfter });

const bookingPlacedImported = z.object({
  after: bookingPlacedAfter.partial({ walk_up_created: true }),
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

const bookingEndedAfter = z.object({
  status: z.enum(["removed", "cancelled"]),
  reversed_charge_id: z.uuid().optional(),
  amount_sen: sen.optional(),
  // A late drop (spec 0011, AC-4, AC-8): what is still owed.
  late: z.boolean().optional(),
  by_admin: z.boolean().optional(),
  owes_sen: sen.optional(),
});

const bookingEnded = z.object({
  before: z.object({ slot_no: slot }),
  after: bookingEndedAfter,
});

const bookingEndedImported = z.object({
  before: z.object({ slot_no: slot.optional() }),
  after: bookingEndedAfter,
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
  "payment_timing",
  "hold_minutes",
  "cancel_hours",
] as const;

export type GameColumn = (typeof GAME_COLUMNS)[number];

const SERIES_CHANGES = ["started", "stopped", "rewritten"] as const;

const gameCreatedAfter = z.object({
  starts_at: z.string(),
  field_id: z.uuid(),
  players_per_side: z.number().int(),
  price_sen: sen,
  player_limit: z.number().int(),
  weekly: z.boolean(),
});

const gameCreated = z.object({ after: gameCreatedAfter });

// The game as created was not kept, only whether it started a series.
const gameCreatedImported = z.object({
  after: gameCreatedAfter.pick({ weekly: true }),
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
    // Spec 0011 AC-18, AC-20: the new price for everyone booked, and the
    // last to book moved to the waitlist.
    repriced: z.number().int().nonnegative().optional(),
    to_waitlist: z
      .array(z.object({ booking_id: z.uuid(), person_id: z.uuid() }))
      .optional(),
  }),
});

const gameCancelled = z.object({
  after: z.object({
    status: z.literal("cancelled"),
    series_stopped: z.boolean(),
    // Spec 0011 AC-15: how many booking charges the cancel reversed.
    reversed_count: z.number().int().nonnegative().optional(),
  }),
});

const seriesStopped = z.object({ after: z.object({ series_id: z.uuid() }) });

const gameOpenedAfter = z.object({
  series_id: z.uuid(),
  starts_at: z.string(),
});

const gameOpened = z.object({ after: gameOpenedAfter });

// A game made outside the tick and with no create request has no series.
const gameOpenedImported = z.object({
  after: gameOpenedAfter.partial({ series_id: true }),
});

const fieldAdded = z.object({ after: z.object({ field_id: z.uuid() }) });

const powerList = z.array(z.enum(POWERS));

const roleSide = z.object({
  role: z.enum(["player", "helper", "owner"]),
  powers: powerList,
});

const roleChanged = z.object({ before: roleSide, after: roleSide });

// role_changes kept the new role, not the powers around it.
const roleChangedImported = z.object({
  after: roleSide.pick({ role: true }),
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

const memberJoinedAfter = z.object({
  member_kind: z.string(),
  claimed: z.boolean(),
});

const memberJoined = z.object({ after: memberJoinedAfter });

const memberJoinedImported = z.object({
  after: memberJoinedAfter.partial({ claimed: true }),
});

const chargeAdded = z.object({
  after: z.object({
    amount_sen: sen,
    pot: z.enum(["social", "team"]),
    kind: z.enum(["booking", "adjustment"]),
    person_id: z.uuid(),
    payer_person_id: z.uuid(),
  }),
});

const chargeReversedAfter = z.object({
  reverses_charge_id: z.uuid(),
  amount_sen: sen,
  released_sen: sen,
  // The charge's person: the row's people also hold its payer.
  person_id: z.uuid().optional(),
});

const chargeReversed = z.object({ after: chargeReversedAfter });

const chargeReversedImported = z.object({
  after: chargeReversedAfter.partial({ released_sen: true }),
});

const PAYMENT_METHODS = ["transfer", "qr", "cash", "grant"] as const;

/** How money came in or went out. */
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

const paymentRecordedAfter = z.object({
  direction: z.enum(["in", "out"]),
  method: z.enum(PAYMENT_METHODS),
  amount_sen: sen,
  charge_ids: z.array(z.uuid()),
});

const paymentRecorded = z.object({ after: paymentRecordedAfter });

const paymentRecordedImported = z.object({
  after: paymentRecordedAfter.partial({ charge_ids: true }),
});

const paymentReversed = z.object({
  after: z.object({
    reverses_payment_id: z.uuid(),
    amount_sen: sen,
  }),
});

// Payment proof and approval (spec 0008). The sender rides along so the
// sentence names them; the row's people also hold who the receipt covers.
const proofSent = z.object({
  after: z.object({
    proof_id: z.uuid(),
    method: z.enum(["qr", "transfer"]),
    claimed_amount_sen: sen,
    target_count: z.number().int().min(1),
    sender_person_id: z.uuid().optional(),
  }),
});

const proofWithdrawn = z.object({
  after: z.object({ proof_id: z.uuid(), status: z.literal("withdrawn") }),
});

const proofApproved = z.object({
  after: z.object({
    proof_id: z.uuid(),
    amount_sen: sen,
    credit_sen: sen,
    charge_ids: z.array(z.uuid()),
    sender_person_id: z.uuid().optional(),
  }),
});

const proofRejected = z.object({
  after: z.object({
    proof_id: z.uuid(),
    reason: z.enum(REJECT_REASONS),
    sender_person_id: z.uuid().optional(),
  }),
});

// Pay timing and limits (spec 0008, child 3).
const bookingExpired = z.object({
  before: z.object({ slot_no: slot }),
  after: z.object({
    status: z.literal("expired"),
    reversed_charge_id: z.uuid().optional(),
    amount_sen: sen.optional(),
    late: z.boolean().optional(),
    owes_sen: sen.optional(),
  }),
});

// After kickoff (spec 0011, build step 5).
const noShowMarked = z.object({
  after: z.object({ owes_sen: sen, let_off_sen: sen.optional() }),
});

const noShowCleared = z.object({
  after: z.object({ restored_sen: sen.optional() }),
});

const chargeLetOff = z.object({
  before: z.object({ amount_sen: sen }),
  after: z.object({ let_off_sen: sen }),
});

const gameStopped = z.object({
  before: z.object({ stopped_price_sen: sen.optional() }),
  after: z.object({
    stopped_price_sen: sen,
    changed_count: z.number().int().min(0),
  }),
});

const lateDropRefilled = z.object({
  after: z.object({
    by_booking_id: z.uuid(),
    amount_sen: sen,
    came_back: z.boolean().optional(),
  }),
});

const handoverOffered = z.object({
  after: z.object({ handover_id: z.uuid(), to_person_id: z.uuid() }),
});

const handoverEnded = z.object({
  after: z.object({ handover_id: z.uuid() }),
});

const handoverAccepted = z.object({
  after: z.object({
    handover_id: z.uuid(),
    new_booking_id: z.uuid(),
    amount_sen: sen,
  }),
});

const cancelSettings = z.object({
  cancel_hours: z.number().int().min(0).max(168),
  late_rule: z.enum(["free_if_refilled", "full", "part"]),
  late_part_percent: z.number().int().min(1).max(99),
  hand_over_on: z.boolean(),
});

const cancelSettingsChanged = z.object({
  before: cancelSettings,
  after: cancelSettings,
});

const blockExemptChanged = z.object({
  after: z.object({ person_id: z.uuid(), on: z.boolean() }),
});

const noticeRetried = z.object({
  after: z.object({ notice_id: z.uuid(), kind: z.enum(NOTICE_KINDS) }),
});

const unpaidReminded = z.object({
  after: z.object({ count: z.number().int().positive() }),
});

const noticeSettings = z.object({
  game_reminder_hours: z.number().int().min(1).max(72),
  chase_every_days: z.number().int().min(1).max(7),
  quiet_start: z.string().regex(/^[0-2][0-9]:[0-5][0-9]$/),
  quiet_end: z.string().regex(/^[0-2][0-9]:[0-5][0-9]$/),
});

const noticeSettingsChanged = z.object({
  before: noticeSettings,
  after: noticeSettings,
});

const waitlistJoined = z.object({ after: z.object({ entry_id: z.uuid() }) });

const waitlistLeft = z.object({
  before: z.object({ entry_id: z.uuid() }),
  after: z.object({ status: z.enum(["left", "passed"]) }),
});

const waitlistRank = z.number().int().positive();

const waitlistMoved = z.object({
  before: z.object({ entry_id: z.uuid(), rank: waitlistRank }),
  after: z.object({ rank: waitlistRank }),
});

const waitlistRemoved = z.object({
  before: z.object({
    entry_id: z.uuid(),
    rank: waitlistRank,
    next_entry_id: z.uuid().optional(),
  }),
  after: z.object({ status: z.literal("removed") }),
});

const waitlistSettings = z.object({
  offer_minutes: z.number().int().min(15).max(1440),
  rush_hours: z.number().int().min(0).max(48),
});

const waitlistSettingsChanged = z.object({
  before: waitlistSettings,
  after: waitlistSettings,
});

const paymentSettingsChanged = z.object({
  after: z.object({
    qr: z.enum(["kept", "set", "removed"]),
    payee_count: z.number().int().min(0),
    bank_set: z.boolean(),
  }),
});

// Cash and handovers (spec 0008, child 2).
const cashRecorded = z.object({
  after: z.object({
    amount_sen: sen,
    credit_sen: sen,
    charge_ids: z.array(z.uuid()),
    payer_person_id: z.uuid(),
    received_by_person_id: z.uuid(),
    withdrawn_proof_id: z.uuid().optional(),
  }),
});

const cashHandedOver = z.object({
  after: z.object({
    handover_id: z.uuid(),
    from_person_id: z.uuid(),
    amount_sen: sen,
  }),
});

// Bank statements (spec 0008, child 4).
const statementImported = z.object({
  after: z.object({
    statement_id: z.uuid(),
    new_count: z.number().int().min(0),
    skipped_count: z.number().int().min(0),
    matched_count: z.number().int().min(0),
  }),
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
      /** Set when the new price went to everyone booked: how many charges changed. */
      readonly repriced: number | undefined;
      /** How many of the last to book went to the waitlist. */
      readonly toWaitlist: number;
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
      /** They were waiting for a spot in that game (spec 0010). */
      readonly fromWaitlist: boolean;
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
      /** The spot it ended on; undefined on an imported row. */
      readonly slotNo: number | undefined;
      readonly status: "removed" | "cancelled";
      /** What a late drop left owed (spec 0011); undefined when it was free. */
      readonly lateOwesSen?: number | undefined;
      /** An admin marked the late drop (AC-8). */
      readonly lateByAdmin?: boolean | undefined;
    }
  | {
      readonly action: "charge_added";
      readonly amountSen: number;
      readonly kind: "booking" | "adjustment";
      /** Who the charge is about (the row's people also hold the payer). */
      readonly personId: string;
    }
  | {
      readonly action: "charge_reversed";
      readonly amountSen: number;
      /** Who the charge was about; undefined on rows recorded before it was kept. */
      readonly personId: string | undefined;
    }
  | {
      readonly action: "payment_recorded";
      readonly amountSen: number;
      readonly direction: "in" | "out";
      readonly method: PaymentMethod;
    }
  | {
      readonly action: "payment_reversed";
      readonly amountSen: number;
    }
  | {
      readonly action: "proof_sent";
      readonly amountSen: number;
      readonly method: "qr" | "transfer";
      /** Whose money it is; undefined when the row did not keep it. */
      readonly senderPersonId: string | undefined;
    }
  | { readonly action: "proof_withdrawn" }
  | {
      readonly action: "proof_approved";
      readonly amountSen: number;
      readonly creditSen: number;
      readonly senderPersonId: string | undefined;
    }
  | {
      readonly action: "proof_rejected";
      readonly reason: RejectReason;
      readonly senderPersonId: string | undefined;
    }
  | {
      readonly action: "payment_settings_changed";
      readonly qr: "kept" | "set" | "removed";
    }
  | {
      readonly action: "cash_recorded";
      readonly amountSen: number;
      readonly creditSen: number;
      readonly payerPersonId: string;
      readonly receivedByPersonId: string;
      /** Set when the cash closed a waiting receipt ("Paid cash instead"). */
      readonly withdrewProof: boolean;
    }
  | {
      readonly action: "booking_expired";
      readonly slotNo: number;
      /** What a late expiry left owed (spec 0011, AC-3); undefined when free. */
      readonly lateOwesSen?: number | undefined;
    }
  | {
      readonly action: "late_drop_refilled";
      readonly amountSen: number;
      /** They booked again themselves (AC-7), not someone new (AC-6). */
      readonly cameBack: boolean;
    }
  | {
      readonly action: "no_show_marked";
      /** What they still owe after the mark; 0 when let off or free. */
      readonly owesSen: number;
      /** Set when the mark also let them off. */
      readonly letOffSen: number | undefined;
    }
  | {
      readonly action: "no_show_cleared";
      /** What came back because the mark had let them off. */
      readonly restoredSen: number | undefined;
    }
  | {
      readonly action: "charge_let_off";
      readonly amountSen: number;
    }
  | {
      readonly action: "game_stopped";
      readonly priceSen: number;
      /** Undefined on the first stop. */
      readonly previousPriceSen: number | undefined;
      readonly changedCount: number;
    }
  | {
      readonly action: "handover_offered";
      readonly toPersonId: string;
    }
  | { readonly action: "handover_withdrawn" }
  | { readonly action: "handover_declined" }
  | {
      readonly action: "handover_accepted";
      readonly amountSen: number;
    }
  | {
      readonly action: "cancel_settings_changed";
      readonly cancelHours: number;
      readonly lateRule: "free_if_refilled" | "full" | "part";
      readonly latePartPercent: number;
      readonly handOverOn: boolean;
    }
  | {
      readonly action: "block_exempt_changed";
      readonly personId: string;
      readonly on: boolean;
    }
  | {
      readonly action: "cash_handed_over";
      readonly amountSen: number;
      readonly fromPersonId: string;
    }
  | {
      readonly action: "statement_imported";
      readonly newCount: number;
      readonly matchedCount: number;
    }
  | {
      readonly action: "notice_retried";
      readonly noticeId: string;
      readonly kind: NoticeKind;
    }
  | { readonly action: "unpaid_reminded"; readonly count: number }
  | { readonly action: "notice_settings_changed" }
  | { readonly action: "waitlist_joined" }
  | {
      readonly action: "waitlist_left";
      /** passed: they said no to a spot. left: they took themselves off. */
      readonly status: "left" | "passed";
    }
  | {
      readonly action: "waitlist_moved";
      readonly fromRank: number;
      readonly toRank: number;
    }
  | { readonly action: "waitlist_removed"; readonly rank: number }
  | {
      readonly action: "waitlist_settings_changed";
      readonly offerMinutes: number;
      readonly rushHours: number;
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
  "proof_sent",
  "proof_withdrawn",
  "proof_approved",
  "proof_rejected",
  "payment_settings_changed",
  "cash_recorded",
  "cash_handed_over",
  "booking_expired",
  "block_exempt_changed",
  "statement_imported",
  "notice_retried",
  "unpaid_reminded",
  "notice_settings_changed",
  "waitlist_joined",
  "waitlist_left",
  "waitlist_moved",
  "waitlist_removed",
  "waitlist_settings_changed",
  "late_drop_refilled",
  "cancel_settings_changed",
  "no_show_marked",
  "no_show_cleared",
  "charge_let_off",
  "game_stopped",
  "handover_offered",
  "handover_withdrawn",
  "handover_declined",
  "handover_accepted",
  "undo",
] as const;

export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

/** The actions whose undo needs a reason (money, AC-8). */
export const MONEY_ACTIONS: readonly ActivityAction[] = [
  "charge_added",
  "payment_recorded",
  "proof_approved",
  "cash_recorded",
  "cash_handed_over",
];

/**
 * One row's action and shapes as a typed change, or undefined when the
 * shape does not parse or the action has no words yet. An undo row is
 * parsed with its original's action and shapes (never imported: an imported
 * row can't be undone). An imported row is parsed with its action's
 * imported shape (AC-13). Pure.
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
  imported: boolean,
): ActivityChange | undefined {
  switch (action) {
    case "booking_placed": {
      const shape = (
        imported ? bookingPlacedImported : bookingPlaced
      ).safeParse({ after });
      return shape.success
        ? {
            action: "booking_placed",
            slotNo: shape.data.after.slot_no,
            walkUpCreated: shape.data.after.walk_up_created ?? false,
            fromWaitlist: shape.data.after.from_waitlist ?? false,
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
      const shape = (imported ? bookingEndedImported : bookingEnded).safeParse({
        before,
        after,
      });
      return shape.success
        ? {
            action: "booking_ended",
            slotNo: shape.data.before.slot_no,
            status: shape.data.after.status,
            // Only a late drop carries what is owed and who marked it.
            ...(shape.data.after.late === true
              ? {
                  lateOwesSen: shape.data.after.owes_sen ?? 0,
                  lateByAdmin: shape.data.after.by_admin === true,
                }
              : {}),
          }
        : undefined;
    }
    case "game_created": {
      const shape = (imported ? gameCreatedImported : gameCreated).safeParse({
        after,
      });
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
            repriced: shape.data.after.repriced,
            toWaitlist: shape.data.after.to_waitlist?.length ?? 0,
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
      return (imported ? gameOpenedImported : gameOpened).safeParse({ after })
        .success
        ? { action: "game_opened" }
        : undefined;
    case "field_added":
      return fieldAdded.safeParse({ after }).success
        ? { action: "field_added" }
        : undefined;
    case "role_changed": {
      const shape = (imported ? roleChangedImported : roleChanged).safeParse({
        before,
        after,
      });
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
      const shape = (imported ? memberJoinedImported : memberJoined).safeParse({
        after,
      });
      return shape.success
        ? {
            action: "member_joined",
            claimed: shape.data.after.claimed ?? false,
          }
        : undefined;
    }
    case "charge_added": {
      const shape = chargeAdded.safeParse({ after });
      return shape.success
        ? {
            action: "charge_added",
            amountSen: shape.data.after.amount_sen,
            kind: shape.data.after.kind,
            personId: shape.data.after.person_id,
          }
        : undefined;
    }
    case "charge_reversed": {
      const shape = (
        imported ? chargeReversedImported : chargeReversed
      ).safeParse({ after });
      return shape.success
        ? {
            action: "charge_reversed",
            amountSen: shape.data.after.amount_sen,
            personId: shape.data.after.person_id,
          }
        : undefined;
    }
    case "payment_recorded": {
      const shape = (
        imported ? paymentRecordedImported : paymentRecorded
      ).safeParse({ after });
      return shape.success
        ? {
            action: "payment_recorded",
            amountSen: shape.data.after.amount_sen,
            direction: shape.data.after.direction,
            method: shape.data.after.method,
          }
        : undefined;
    }
    case "payment_reversed": {
      const shape = paymentReversed.safeParse({ after });
      return shape.success
        ? {
            action: "payment_reversed",
            amountSen: shape.data.after.amount_sen,
          }
        : undefined;
    }
    case "proof_sent": {
      const shape = proofSent.safeParse({ after });
      return shape.success
        ? {
            action: "proof_sent",
            amountSen: shape.data.after.claimed_amount_sen,
            method: shape.data.after.method,
            senderPersonId: shape.data.after.sender_person_id,
          }
        : undefined;
    }
    case "proof_withdrawn":
      return proofWithdrawn.safeParse({ after }).success
        ? { action: "proof_withdrawn" }
        : undefined;
    case "proof_approved": {
      const shape = proofApproved.safeParse({ after });
      return shape.success
        ? {
            action: "proof_approved",
            amountSen: shape.data.after.amount_sen,
            creditSen: shape.data.after.credit_sen,
            senderPersonId: shape.data.after.sender_person_id,
          }
        : undefined;
    }
    case "proof_rejected": {
      const shape = proofRejected.safeParse({ after });
      return shape.success
        ? {
            action: "proof_rejected",
            reason: shape.data.after.reason,
            senderPersonId: shape.data.after.sender_person_id,
          }
        : undefined;
    }
    case "payment_settings_changed": {
      const shape = paymentSettingsChanged.safeParse({ after });
      return shape.success
        ? { action: "payment_settings_changed", qr: shape.data.after.qr }
        : undefined;
    }
    case "cash_recorded": {
      const shape = cashRecorded.safeParse({ after });
      return shape.success
        ? {
            action: "cash_recorded",
            amountSen: shape.data.after.amount_sen,
            creditSen: shape.data.after.credit_sen,
            payerPersonId: shape.data.after.payer_person_id,
            receivedByPersonId: shape.data.after.received_by_person_id,
            withdrewProof: shape.data.after.withdrawn_proof_id !== undefined,
          }
        : undefined;
    }
    case "cash_handed_over": {
      const shape = cashHandedOver.safeParse({ after });
      return shape.success
        ? {
            action: "cash_handed_over",
            amountSen: shape.data.after.amount_sen,
            fromPersonId: shape.data.after.from_person_id,
          }
        : undefined;
    }
    case "statement_imported": {
      const shape = statementImported.safeParse({ after });
      return shape.success
        ? {
            action: "statement_imported",
            newCount: shape.data.after.new_count,
            matchedCount: shape.data.after.matched_count,
          }
        : undefined;
    }
    case "booking_expired": {
      const shape = bookingExpired.safeParse({ before, after });
      return shape.success
        ? {
            action: "booking_expired",
            slotNo: shape.data.before.slot_no,
            ...(shape.data.after.late === true
              ? { lateOwesSen: shape.data.after.owes_sen ?? 0 }
              : {}),
          }
        : undefined;
    }
    case "late_drop_refilled": {
      const shape = lateDropRefilled.safeParse({ after });
      return shape.success
        ? {
            action: "late_drop_refilled",
            amountSen: shape.data.after.amount_sen,
            cameBack: shape.data.after.came_back === true,
          }
        : undefined;
    }
    case "no_show_marked": {
      const shape = noShowMarked.safeParse({ after });
      return shape.success
        ? {
            action: "no_show_marked",
            owesSen: shape.data.after.owes_sen,
            letOffSen: shape.data.after.let_off_sen,
          }
        : undefined;
    }
    case "no_show_cleared": {
      const shape = noShowCleared.safeParse({ after });
      return shape.success
        ? {
            action: "no_show_cleared",
            restoredSen: shape.data.after.restored_sen,
          }
        : undefined;
    }
    case "charge_let_off": {
      const shape = chargeLetOff.safeParse({ before, after });
      return shape.success
        ? { action: "charge_let_off", amountSen: shape.data.before.amount_sen }
        : undefined;
    }
    case "game_stopped": {
      const shape = gameStopped.safeParse({ before, after });
      return shape.success
        ? {
            action: "game_stopped",
            priceSen: shape.data.after.stopped_price_sen,
            previousPriceSen: shape.data.before.stopped_price_sen,
            changedCount: shape.data.after.changed_count,
          }
        : undefined;
    }
    case "handover_offered": {
      const shape = handoverOffered.safeParse({ after });
      return shape.success
        ? {
            action: "handover_offered",
            toPersonId: shape.data.after.to_person_id,
          }
        : undefined;
    }
    case "handover_withdrawn":
    case "handover_declined":
      return handoverEnded.safeParse({ after }).success
        ? { action }
        : undefined;
    case "handover_accepted": {
      const shape = handoverAccepted.safeParse({ after });
      return shape.success
        ? {
            action: "handover_accepted",
            amountSen: shape.data.after.amount_sen,
          }
        : undefined;
    }
    case "cancel_settings_changed": {
      const shape = cancelSettingsChanged.safeParse({ before, after });
      return shape.success
        ? {
            action: "cancel_settings_changed",
            cancelHours: shape.data.after.cancel_hours,
            lateRule: shape.data.after.late_rule,
            latePartPercent: shape.data.after.late_part_percent,
            handOverOn: shape.data.after.hand_over_on,
          }
        : undefined;
    }
    case "block_exempt_changed": {
      const shape = blockExemptChanged.safeParse({ after });
      return shape.success
        ? {
            action: "block_exempt_changed",
            personId: shape.data.after.person_id,
            on: shape.data.after.on,
          }
        : undefined;
    }
    case "notice_retried": {
      const shape = noticeRetried.safeParse({ after });
      return shape.success
        ? {
            action: "notice_retried",
            noticeId: shape.data.after.notice_id,
            kind: shape.data.after.kind,
          }
        : undefined;
    }
    case "unpaid_reminded": {
      const shape = unpaidReminded.safeParse({ after });
      return shape.success
        ? { action: "unpaid_reminded", count: shape.data.after.count }
        : undefined;
    }
    case "notice_settings_changed":
      return noticeSettingsChanged.safeParse({ before, after }).success
        ? { action: "notice_settings_changed" }
        : undefined;
    case "waitlist_joined":
      return waitlistJoined.safeParse({ after }).success
        ? { action: "waitlist_joined" }
        : undefined;
    case "waitlist_left": {
      const shape = waitlistLeft.safeParse({ before, after });
      return shape.success
        ? { action: "waitlist_left", status: shape.data.after.status }
        : undefined;
    }
    case "waitlist_moved": {
      const shape = waitlistMoved.safeParse({ before, after });
      return shape.success
        ? {
            action: "waitlist_moved",
            fromRank: shape.data.before.rank,
            toRank: shape.data.after.rank,
          }
        : undefined;
    }
    case "waitlist_removed": {
      const shape = waitlistRemoved.safeParse({ before, after });
      return shape.success
        ? { action: "waitlist_removed", rank: shape.data.before.rank }
        : undefined;
    }
    case "waitlist_settings_changed": {
      const shape = waitlistSettingsChanged.safeParse({ before, after });
      return shape.success
        ? {
            action: "waitlist_settings_changed",
            offerMinutes: shape.data.after.offer_minutes,
            rushHours: shape.data.after.rush_hours,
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
                false,
              ),
      };
    default:
      return undefined;
  }
}
