import "server-only";
import { z } from "zod";
import type { Caller } from "@/lib/auth/caller";
import { signedReadUrl, signedReadUrls } from "@/lib/storage";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { qrFileName, targetsForDatabase } from "./lib/states";
import {
  CHECK_CODES,
  PAY_METHODS,
  PAY_STATES,
  PROOF_STATUSES,
  READING_STATUSES,
  REJECT_REASONS,
  type CheckCode,
  type PayMethod,
  type PayState,
  type ProofStatus,
  type ProofTarget,
  type ReadingStatus,
  type RejectReason,
} from "./schemas";

/**
 * The payment reads (spec 0008, child 1). Each one calls its api read
 * wrapper with the caller's own session, so Postgres decides what the
 * caller may see (the owner, a payments helper over the sender, the person
 * themselves). Pictures leave only as 5 minute signed links made here,
 * after the database said yes.
 */

/** Rows per page of the receipts queue (AC-9). */
export const QUEUE_PAGE_SIZE = 20;
/** Rows per page of the owed list (AC-18). */
export const OWED_PAGE_SIZE = 30;

const sen = z.coerce.number().int();
const optionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? undefined);
const optionalId = z
  .uuid()
  .nullish()
  .transform((value) => value ?? undefined);
const reason = z
  .enum(REJECT_REASONS)
  .nullish()
  .transform((value) => value ?? undefined);

const targetRowSchema = z.object({
  position: z.number().int(),
  kind: z.enum(["booking", "person", "balance"]),
  booking_id: optionalId,
  person_id: optionalId,
  display_name: optionalText,
  starts_at: optionalText,
  field_name: optionalText,
  owed_sen: sen,
});

/** One thing a receipt covers, with what it owes now and who and which game it is. */
export type TargetView = {
  readonly target: ProofTarget;
  readonly name: string | undefined;
  readonly startsAt: string | undefined;
  readonly fieldName: string | undefined;
  readonly owedSen: number;
};

function toTargetView(row: z.infer<typeof targetRowSchema>): TargetView {
  const target: ProofTarget =
    row.kind === "booking" && row.booking_id !== undefined
      ? { kind: "booking", bookingId: row.booking_id }
      : row.kind === "person" && row.person_id !== undefined
        ? { kind: "person", personId: row.person_id }
        : { kind: "balance" };
  return {
    target,
    name: row.display_name,
    startsAt: row.starts_at,
    fieldName: row.field_name,
    owedSen: row.owed_sen,
  };
}

const targetsSchema = z
  .array(targetRowSchema)
  .transform((rows) => rows.map(toTargetView));

/** Turns a database error into the named error a page can show, or throws. */
function failure(error: { code?: string; message?: string }, where: string) {
  return error.code === "P0001"
    ? { ok: false as const, error: error.message ?? "" }
    : (() => {
        throw new Error(`payments.${where}_failed: ${error.code ?? ""}`);
      })();
}

/** A read that may be refused: the data, or the business error's name. */
export type Read<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: string };

// ---------------------------------------------------------------------------
// The pay screen (AC-1, AC-2, AC-6, AC-22)
// ---------------------------------------------------------------------------

/** A pay first hold as the server counts it (spec 0008, AC-32). */
const holdSchema = z.object({
  hold_until: z.string(),
  seconds_left: z.number().int().min(0),
});

/** A running hold: when it ends, and the seconds left by the database clock. */
export type Hold = {
  readonly holdUntil: string;
  readonly secondsLeft: number;
};

function toHold(data: z.infer<typeof holdSchema>): Hold {
  return { holdUntil: data.hold_until, secondsLeft: data.seconds_left };
}

const payScreenSchema = z.object({
  sender_person_id: z.uuid(),
  sender_name: optionalText,
  is_self: z.boolean(),
  booking_id: optionalId,
  targets: targetsSchema,
  total_sen: sen,
  owed_sen: sen,
  credit_sen: sen,
  bank_name: optionalText,
  bank_account_no: optionalText,
  bank_account_holder: optionalText,
  has_qr: z.boolean(),
  booking_freed: z.boolean(),
  hold: holdSchema.nullish(),
});

/** Everything the pay screen shows before the player picks a picture. */
export type PayScreen = {
  readonly senderPersonId: string;
  readonly senderName: string;
  /** False when an admin attaches a receipt for a player. */
  readonly isSelf: boolean;
  /** The booking the screen opened from, when its charge is the sender's. */
  readonly bookingId: string | undefined;
  readonly targets: readonly TargetView[];
  /** What the chosen targets owe now, each charge counted once. */
  readonly totalSen: number;
  readonly owedSen: number;
  readonly creditSen: number;
  readonly bank: {
    readonly name: string | undefined;
    readonly accountNo: string | undefined;
    readonly holder: string | undefined;
  };
  readonly hasQr: boolean;
  /** The booking the screen opened from was freed by its hold (AC-34). */
  readonly bookingFreed: boolean;
  /** The opened booking's running hold, while it is unpaid or rejected (AC-32). */
  readonly hold: Hold | undefined;
};

function toPayScreen(data: z.infer<typeof payScreenSchema>): PayScreen {
  return {
    senderPersonId: data.sender_person_id,
    senderName: data.sender_name ?? "",
    isSelf: data.is_self,
    bookingId: data.booking_id,
    targets: data.targets,
    totalSen: data.total_sen,
    owedSen: data.owed_sen,
    creditSen: data.credit_sen,
    bank: {
      name: data.bank_name,
      accountNo: data.bank_account_no,
      holder: data.bank_account_holder,
    },
    hasQr: data.has_qr,
    bookingFreed: data.booking_freed,
    hold:
      data.hold === null || data.hold === undefined
        ? undefined
        : toHold(data.hold),
  };
}

/**
 * The pay screen for the caller, or for a player an admin with payments
 * attaches for (personId). A booking opens as the one target only when its
 * charge payer is the sender, else the screen starts on "My balance".
 * With targets, the owed sums are for those targets.
 */
export async function getPayScreen(
  caller: Caller,
  bookingId: string | undefined,
  personId: string | undefined,
  targets?: readonly ProofTarget[],
): Promise<Read<PayScreen>> {
  if (caller.kind !== "person") {
    return { ok: false, error: "not_signed_in" };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("pay_screen", {
    booking_id: bookingId,
    person_id: personId,
    targets: targets === undefined ? undefined : targetsForDatabase(targets),
  });
  if (error) {
    return failure(error, "pay_screen");
  }
  return { ok: true, data: toPayScreen(payScreenSchema.parse(data)) };
}

/** The club QR as 5 minute links: one to show it, one that saves it. */
export type ClubQr = {
  readonly viewUrl: string;
  /** Downloads as 14-jalur-pay-qr.<ext> (AC-22). */
  readonly downloadUrl: string;
};

/** The club QR for an active member, or undefined when none is set (AC-22). */
export async function getClubQr(caller: Caller): Promise<ClubQr | undefined> {
  if (caller.kind !== "person") {
    return undefined;
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("club_qr_path");
  if (error) {
    if (error.code === "P0001") {
      return undefined;
    }
    throw new Error(`payments.qr_failed: ${error.code}`);
  }
  if (typeof data !== "string" || data === "") {
    return undefined;
  }
  const [viewUrl, downloadUrl] = await Promise.all([
    signedReadUrl("club-assets", data),
    signedReadUrl("club-assets", data, { download: qrFileName(data) }),
  ]);
  return viewUrl === undefined || downloadUrl === undefined
    ? undefined
    : { viewUrl, downloadUrl };
}

/** Active members for "Add a person": names only, up to 10 (AC-2). */
export async function searchPayMembers(
  caller: Caller,
  search: string,
): Promise<readonly { readonly personId: string; readonly name: string }[]> {
  if (caller.kind !== "person") {
    return [];
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("search_members_for_pay", {
    search,
  });
  if (error) {
    if (error.code === "P0001") {
      return [];
    }
    throw new Error(`payments.search_failed: ${error.code}`);
  }
  return data.map((row) => ({
    personId: row.person_id,
    name: row.display_name,
  }));
}

// ---------------------------------------------------------------------------
// The receipts queue and one receipt (AC-9, AC-14)
// ---------------------------------------------------------------------------

const readingSchema = z.object({
  status: z.enum(READING_STATUSES),
  reference_id: optionalText,
  paid_at: optionalText,
  amount_sen: sen.nullish().transform((value) => value ?? undefined),
  payee_name: optionalText,
});

/** What the reader found on a receipt (spec 0008, AC-43). */
export type Reading = {
  readonly status: ReadingStatus;
  readonly referenceId: string | undefined;
  readonly paidAt: string | undefined;
  readonly amountSen: number | undefined;
  readonly payeeName: string | undefined;
};

const checkSchema = z.object({
  code: z.enum(CHECK_CODES),
  owed_sen: sen.optional(),
  read_sen: sen.optional(),
  proof_id: z.uuid().optional(),
  at: z.string().optional(),
  name: optionalText,
});

/**
 * One warning on a receipt (AC-45, AC-46), with the detail it shows: what
 * the targets owe now, or the earlier receipt a picture or reference was
 * already used on.
 */
export type ProofCheck = {
  readonly code: CheckCode;
  readonly owedSen: number | undefined;
  readonly readSen: number | undefined;
  readonly otherProofId: string | undefined;
  readonly otherAt: string | undefined;
  readonly otherName: string | undefined;
};

function toCheck(row: z.infer<typeof checkSchema>): ProofCheck {
  return {
    code: row.code,
    owedSen: row.owed_sen,
    readSen: row.read_sen,
    otherProofId: row.proof_id,
    otherAt: row.at,
    otherName: row.name,
  };
}

const proofRowSchema = z.object({
  proof_id: z.uuid(),
  version: z.number().int(),
  status: z.enum(PROOF_STATUSES),
  sender_person_id: z.uuid(),
  sender_name: optionalText,
  last4: optionalText,
  method: z.enum(PAY_METHODS),
  claimed_amount_sen: sen,
  created_at: z.string(),
  path: z.string(),
  can_decide: z.boolean(),
  can_cash_instead: z.boolean(),
  targets: targetsSchema,
  reading: readingSchema.nullish().transform((value) => value ?? undefined),
  checks: z.array(checkSchema),
  bank_confirmed: z.boolean(),
  pile: z.enum(["matches", "needs_look"]),
});

/** One waiting receipt as the queue shows it. */
export type ProofRow = {
  readonly proofId: string;
  readonly version: number;
  readonly status: ProofStatus;
  readonly senderPersonId: string;
  readonly senderName: string;
  readonly last4: string | undefined;
  readonly method: PayMethod;
  readonly claimedAmountSen: number;
  readonly createdAt: string;
  /** False on the caller's own receipt: a helper with payments decides it. */
  readonly canDecide: boolean;
  /** "Paid cash instead" shows: payments and cash over the sender (AC-24). */
  readonly canCashInstead: boolean;
  readonly targets: readonly TargetView[];
  /** A 5 minute link to the picture, or undefined when it can not be made. */
  readonly imageUrl: string | undefined;
  /** What the reader found; undefined for a receipt with no reading. */
  readonly reading: Reading | undefined;
  /** Stored checks first, then live ones (AC-46). Empty means it reads clean. */
  readonly checks: readonly ProofCheck[];
  /** A statement line is matched to it (AC-47). */
  readonly bankConfirmed: boolean;
  /** Which part of the Receipts tab it shows in (AC-47). */
  readonly pile: "matches" | "needs_look";
};

function toProofRow(
  row: z.infer<typeof proofRowSchema>,
  urls: ReadonlyMap<string, string>,
): ProofRow {
  return {
    proofId: row.proof_id,
    version: row.version,
    status: row.status,
    senderPersonId: row.sender_person_id,
    senderName: row.sender_name ?? "",
    last4: row.last4,
    method: row.method,
    claimedAmountSen: row.claimed_amount_sen,
    createdAt: row.created_at,
    canDecide: row.can_decide,
    canCashInstead: row.can_cash_instead,
    targets: row.targets,
    imageUrl: urls.get(row.path),
    reading:
      row.reading === undefined
        ? undefined
        : {
            status: row.reading.status,
            referenceId: row.reading.reference_id,
            paidAt: row.reading.paid_at,
            amountSen: row.reading.amount_sen,
            payeeName: row.reading.payee_name,
          },
    checks: row.checks.map(toCheck),
    bankConfirmed: row.bank_confirmed,
    pile: row.pile,
  };
}

const queueSchema = z.object({
  waiting: sen,
  total: sen,
  rows: z.array(proofRowSchema),
  matches: z.array(proofRowSchema),
  matches_sen: sen,
  matches_confirmed: sen,
});

/**
 * The Receipts tab (AC-9, AC-47): every Matches receipt with their read
 * total and how many the bank confirmed, and one page of "Needs a look".
 */
export type ProofQueue = {
  /** Every waiting receipt the caller sees, in both piles. */
  readonly waiting: number;
  /** "Needs a look" receipts in all; rows is one page of them. */
  readonly total: number;
  readonly rows: readonly ProofRow[];
  readonly matches: readonly ProofRow[];
  readonly matchesSen: number;
  readonly matchesConfirmed: number;
};

/**
 * Every waiting receipt of the club, oldest first (AC-9), split into
 * Matches and one page of 20 of "Needs a look" (AC-47).
 */
export async function getProofQueue(
  caller: Caller,
  page: number,
): Promise<Read<ProofQueue>> {
  if (caller.kind !== "person") {
    return { ok: false, error: "not_signed_in" };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("proof_queue", { page });
  if (error) {
    return failure(error, "queue");
  }
  const parsed = queueSchema.parse(data);
  const urls = await signedReadUrls(
    "receipts",
    [...parsed.rows, ...parsed.matches].map((row) => row.path),
  );
  return {
    ok: true,
    data: {
      waiting: parsed.waiting,
      total: parsed.total,
      rows: parsed.rows.map((row) => toProofRow(row, urls)),
      matches: parsed.matches.map((row) => toProofRow(row, urls)),
      matchesSen: parsed.matches_sen,
      matchesConfirmed: parsed.matches_confirmed,
    },
  };
}

const recentSchema = z.object({
  proof_id: z.uuid(),
  status: z.enum(PROOF_STATUSES),
  claimed_amount_sen: sen,
  approved_amount_sen: sen.nullish().transform((value) => value ?? undefined),
  reject_reason: reason,
  created_at: z.string(),
});

const detailSchema = proofRowSchema.extend({
  reject_reason: reason,
  is_own: z.boolean(),
  recent: z.array(recentSchema),
});

/** An earlier receipt of the same sender. */
export type RecentProof = {
  readonly proofId: string;
  readonly status: ProofStatus;
  readonly claimedAmountSen: number;
  readonly approvedAmountSen: number | undefined;
  readonly rejectReason: RejectReason | undefined;
  readonly createdAt: string;
};

/** One receipt opened from the queue: the picture large and the sender's last 5. */
export type ProofDetail = ProofRow & {
  readonly isOwn: boolean;
  readonly recent: readonly RecentProof[];
};

/** One receipt for the detail view (AC-9). */
export async function getProofDetail(
  caller: Caller,
  proofId: string,
): Promise<Read<ProofDetail>> {
  if (caller.kind !== "person") {
    return { ok: false, error: "not_signed_in" };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("proof_detail", {
    proof_id: proofId,
  });
  if (error) {
    return failure(error, "detail");
  }
  const parsed = detailSchema.parse(data);
  const url = await signedReadUrl("receipts", parsed.path);
  return {
    ok: true,
    data: {
      ...toProofRow(
        parsed,
        new Map(url === undefined ? [] : [[parsed.path, url]]),
      ),
      isOwn: parsed.is_own,
      recent: parsed.recent.map((row) => ({
        proofId: row.proof_id,
        status: row.status,
        claimedAmountSen: row.claimed_amount_sen,
        approvedAmountSen: row.approved_amount_sen,
        rejectReason: row.reject_reason,
        createdAt: row.created_at,
      })),
    },
  };
}

/** A 5 minute link to a receipt picture, only for who may see it (AC-14). */
export async function getProofImageUrl(
  caller: Caller,
  proofId: string,
): Promise<Read<string>> {
  if (caller.kind !== "person") {
    return { ok: false, error: "not_signed_in" };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("proof_image", {
    proof_id: proofId,
  });
  if (error) {
    return failure(error, "image");
  }
  const url =
    typeof data === "string"
      ? await signedReadUrl("receipts", data)
      : undefined;
  return url === undefined
    ? { ok: false, error: "proof_not_found" }
    : { ok: true, data: url };
}

// ---------------------------------------------------------------------------
// The game board (AC-17)
// ---------------------------------------------------------------------------

const boardRowSchema = z.object({
  booking_id: z.uuid(),
  person_id: z.uuid(),
  member_id: optionalId,
  display_name: optionalText,
  slot_no: z.number().int(),
  state: z.enum(PAY_STATES),
  reject_reason: reason,
  owed_sen: sen,
  paid_by_name: optionalText,
  method: z
    .enum(["transfer", "qr", "cash", "grant"])
    .nullish()
    .transform((value) => value ?? undefined),
  payer_person_id: z.uuid(),
  cash_with_name: optionalText,
  can_record_cash: z.boolean(),
  waiting_proof_id: optionalId,
  can_add_receipt: z.boolean(),
  hold_until: optionalText,
  dropped_late_at: optionalText,
  refilled_by_name: optionalText,
  no_show: z.boolean().optional(),
  let_off_sen: z.number().int().optional(),
  can_let_off: z.boolean(),
});

const boardSchema = z.object({
  rows: z.array(boardRowSchema),
  paid: sen,
  proof_sent: sen,
  unpaid: sen,
  rejected: sen,
  collected_sen: sen,
  owed_sen: sen,
});

/** One booking on the paid and unpaid board. */
export type BoardRow = {
  readonly bookingId: string;
  readonly personId: string;
  readonly memberId: string | undefined;
  readonly name: string;
  readonly slotNo: number;
  readonly state: PayState;
  readonly rejectReason: RejectReason | undefined;
  /** When a running pay first hold ends; only while unpaid or rejected (AC-32). */
  readonly holdUntil: string | undefined;
  readonly owedSen: number;
  readonly paidByName: string | undefined;
  readonly method: "transfer" | "qr" | "cash" | "grant" | undefined;
  /** A waiting receipt the caller may open. */
  readonly waitingProofId: string | undefined;
  readonly canAddReceipt: boolean;
  /** Whose money the booking is: the payer of its charge. */
  readonly payerPersonId: string;
  /** Who holds the cash that paid it, on a row paid in cash (AC-23). */
  readonly cashWithName: string | undefined;
  /** "Paid cash" shows: cash over the payer (AC-23). */
  readonly canRecordCash: boolean;
  /** When the player dropped late: the booking ended, its charge stays (spec 0011, AC-9). */
  readonly droppedLateAt: string | undefined;
  /** Who refilled the late drop, so it no longer owes (AC-6). */
  readonly refilledByName: string | undefined;
  /** Marked as a no show (spec 0011, AC-10). */
  readonly noShow: boolean;
  /** What they were let off; undefined when not let off (AC-12). */
  readonly letOffSen: number | undefined;
  /** "Let off" shows: a late drop or no show with a charge, payments over them (AC-12). */
  readonly canLetOff: boolean;
};

/** A game's paid and unpaid board with its counts and totals. */
export type GameBoard = {
  readonly rows: readonly BoardRow[];
  readonly counts: {
    readonly paid: number;
    readonly proofSent: number;
    readonly unpaid: number;
    readonly rejected: number;
  };
  readonly collectedSen: number;
  readonly owedSen: number;
};

/** The board of one game, for the owner and helpers with payments or cash (AC-17). */
export async function getGameBoard(
  caller: Caller,
  gameId: string,
): Promise<Read<GameBoard>> {
  if (caller.kind !== "person") {
    return { ok: false, error: "not_signed_in" };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("game_pay_board", {
    game_id: gameId,
  });
  if (error) {
    return failure(error, "board");
  }
  const parsed = boardSchema.parse(data);
  return {
    ok: true,
    data: {
      rows: parsed.rows.map((row) => ({
        bookingId: row.booking_id,
        personId: row.person_id,
        memberId: row.member_id,
        name: row.display_name ?? "",
        slotNo: row.slot_no,
        holdUntil: row.hold_until,
        state: row.state,
        rejectReason: row.reject_reason,
        owedSen: row.owed_sen,
        paidByName: row.paid_by_name,
        method: row.method,
        waitingProofId: row.waiting_proof_id,
        canAddReceipt: row.can_add_receipt,
        payerPersonId: row.payer_person_id,
        cashWithName: row.cash_with_name,
        canRecordCash: row.can_record_cash,
        droppedLateAt: row.dropped_late_at,
        refilledByName: row.refilled_by_name,
        noShow: row.no_show === true,
        letOffSen: row.let_off_sen,
        canLetOff: row.can_let_off,
      })),
      counts: {
        paid: parsed.paid,
        proofSent: parsed.proof_sent,
        unpaid: parsed.unpaid,
        rejected: parsed.rejected,
      },
      collectedSen: parsed.collected_sen,
      owedSen: parsed.owed_sen,
    },
  };
}

// ---------------------------------------------------------------------------
// The owed list (AC-18)
// ---------------------------------------------------------------------------

const owedRowSchema = z.object({
  person_id: z.uuid(),
  member_id: optionalId,
  display_name: optionalText,
  last4: optionalText,
  owed_sen: sen,
  credit_sen: sen,
  oldest_at: z.string(),
  waiting: sen,
  blocked: z.boolean(),
  exempt: z.boolean(),
  exempt_note: optionalText,
  can_exempt: z.boolean(),
});

/** One payer who owes. */
export type OwedRow = {
  readonly personId: string;
  readonly memberId: string | undefined;
  readonly name: string;
  readonly last4: string | undefined;
  readonly owedSen: number;
  readonly creditSen: number;
  readonly oldestAt: string;
  readonly waiting: number;
  /** Past the block limit with no receipt waiting (AC-38), exception or not. */
  readonly blocked: boolean;
  /** The admin exception: undefined when off, else its note (AC-40). */
  readonly exemptNote: string | undefined;
  /** False on the caller's own row: nobody decides their own money. */
  readonly canExempt: boolean;
};

/** Everyone who owes, oldest open charge first, 30 a page (AC-18). */
export async function getOwedList(
  caller: Caller,
  page: number,
): Promise<
  Read<{ readonly total: number; readonly rows: readonly OwedRow[] }>
> {
  if (caller.kind !== "person") {
    return { ok: false, error: "not_signed_in" };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("owed_list", { page });
  if (error) {
    return failure(error, "owed");
  }
  const parsed = z
    .object({ total: sen, rows: z.array(owedRowSchema) })
    .parse(data);
  return {
    ok: true,
    data: {
      total: parsed.total,
      rows: parsed.rows.map((row) => ({
        personId: row.person_id,
        memberId: row.member_id,
        name: row.display_name ?? "",
        last4: row.last4,
        owedSen: row.owed_sen,
        creditSen: row.credit_sen,
        oldestAt: row.oldest_at,
        waiting: row.waiting,
        blocked: row.blocked,
        exemptNote: row.exempt ? (row.exempt_note ?? "") : undefined,
        canExempt: row.can_exempt,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// The money page (AC-19, AC-20)
// ---------------------------------------------------------------------------

const moneySchema = z.object({
  person_id: z.uuid(),
  display_name: optionalText,
  is_self: z.boolean(),
  can_record_cash: z.boolean(),
  owed_sen: sen,
  credit_sen: sen,
  refundable_sen: sen,
  can_refund_transfer: z.boolean(),
  can_refund_cash: z.boolean(),
  open_charges: z.array(
    z.object({
      charge_id: z.uuid(),
      booking_id: optionalId,
      kind: z.string(),
      pot: z.string(),
      amount_sen: sen,
      open_sen: sen,
      created_at: z.string(),
      starts_at: optionalText,
      field_name: optionalText,
      booking_active: z.boolean().nullish(),
      for_name: optionalText,
    }),
  ),
  proofs: z.array(
    z.object({
      proof_id: z.uuid(),
      version: z.number().int(),
      status: z.enum(PROOF_STATUSES),
      method: z.enum(PAY_METHODS),
      claimed_amount_sen: sen,
      approved_amount_sen: sen
        .nullish()
        .transform((value) => value ?? undefined),
      reject_reason: reason,
      created_at: z.string(),
      can_withdraw: z.boolean(),
      targets: targetsSchema,
    }),
  ),
  paid_for_me: z.array(
    z.object({
      payer_name: optionalText,
      amount_sen: sen,
      starts_at: optionalText,
      at: z.string(),
    }),
  ),
});

/** An open charge on the money page, with its own Pay button. */
export type OpenCharge = {
  readonly chargeId: string;
  readonly bookingId: string | undefined;
  readonly kind: string;
  readonly amountSen: number;
  readonly openSen: number;
  readonly createdAt: string;
  readonly startsAt: string | undefined;
  readonly fieldName: string | undefined;
  /** Pay opens on this booking only while it is active. */
  readonly bookingActive: boolean;
  /** The person the charge is for, when it is not the payer. */
  readonly forName: string | undefined;
};

/** A receipt on the money page. */
export type MoneyProof = {
  readonly proofId: string;
  readonly version: number;
  readonly status: ProofStatus;
  readonly method: PayMethod;
  readonly claimedAmountSen: number;
  readonly approvedAmountSen: number | undefined;
  readonly rejectReason: RejectReason | undefined;
  readonly createdAt: string;
  readonly canWithdraw: boolean;
  readonly targets: readonly TargetView[];
};

/** A payment someone else made for this person. */
export type PaidForMe = {
  readonly payerName: string;
  readonly amountSen: number;
  readonly startsAt: string | undefined;
  readonly at: string;
};

/** One person's money: owed, credit, open charges, receipts and payments others made. */
export type Money = {
  readonly personId: string;
  readonly name: string;
  readonly isSelf: boolean;
  /** "Paid cash" toward this person's balance shows (AC-24). */
  readonly canRecordCash: boolean;
  readonly owedSen: number;
  readonly creditSen: number;
  /** Credit that is real money, not a grant: what a refund may pay back (spec 0011, AC-22). */
  readonly refundableSen: number;
  /** The refund methods the viewer may record for this person (AC-22). */
  readonly canRefund: { readonly transfer: boolean; readonly cash: boolean };
  readonly openCharges: readonly OpenCharge[];
  readonly proofs: readonly MoneyProof[];
  readonly paidForMe: readonly PaidForMe[];
};

/** The caller's own money page, or a player's for an admin with payments over them (AC-19). */
export async function getMoney(
  caller: Caller,
  personId: string | undefined,
): Promise<Read<Money>> {
  if (caller.kind !== "person") {
    return { ok: false, error: "not_signed_in" };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("person_money", {
    person_id: personId,
  });
  if (error) {
    return failure(error, "money");
  }
  const parsed = moneySchema.parse(data);
  return {
    ok: true,
    data: {
      personId: parsed.person_id,
      name: parsed.display_name ?? "",
      isSelf: parsed.is_self,
      canRecordCash: parsed.can_record_cash,
      owedSen: parsed.owed_sen,
      creditSen: parsed.credit_sen,
      refundableSen: parsed.refundable_sen,
      canRefund: {
        transfer: parsed.can_refund_transfer,
        cash: parsed.can_refund_cash,
      },
      openCharges: parsed.open_charges.map((row) => ({
        chargeId: row.charge_id,
        bookingId: row.booking_id,
        kind: row.kind,
        amountSen: row.amount_sen,
        openSen: row.open_sen,
        createdAt: row.created_at,
        startsAt: row.starts_at,
        fieldName: row.field_name,
        bookingActive: row.booking_active === true,
        forName: row.for_name,
      })),
      proofs: parsed.proofs.map((row) => ({
        proofId: row.proof_id,
        version: row.version,
        status: row.status,
        method: row.method,
        claimedAmountSen: row.claimed_amount_sen,
        approvedAmountSen: row.approved_amount_sen,
        rejectReason: row.reject_reason,
        createdAt: row.created_at,
        canWithdraw: row.can_withdraw,
        targets: row.targets,
      })),
      paidForMe: parsed.paid_for_me.map((row) => ({
        payerName: row.payer_name ?? "",
        amountSen: row.amount_sen,
        startsAt: row.starts_at,
        at: row.at,
      })),
    },
  };
}

/** What the caller owes now, for the "You owe" banner, or 0 (AC-20). */
export async function getMyOwedSen(caller: Caller): Promise<number> {
  if (caller.kind !== "person" || caller.status !== "active") {
    return 0;
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("my_balance");
  if (error) {
    throw new Error(`payments.balance_failed: ${error.code}`);
  }
  return Number(data[0]?.owed_sen ?? 0);
}

/** One overdue charge of the caller's payer (AC-37). */
export type OverdueCharge = {
  readonly chargeId: string;
  readonly gameId: string;
  /** The game's date in the club time zone, YYYY-MM-DD. */
  readonly gameDate: string;
  readonly daysOverdue: number;
  readonly openSen: number;
};

/** The caller's holds, overdue charges and block, for the pitch and banners. */
export type MyPayStatus = {
  readonly holds: readonly (Hold & {
    readonly bookingId: string;
    readonly gameId: string;
  })[];
  readonly overdue: readonly OverdueCharge[];
  /** True when a new self booking is refused with payment_overdue (AC-38). */
  readonly blocked: boolean;
  /** Everything the payer owes, the amount "Pay {amount} to book again" names. */
  readonly owedSen: number;
};

const myPayStatusSchema = z.object({
  holds: z.array(
    holdSchema.extend({ booking_id: z.uuid(), game_id: z.uuid() }),
  ),
  overdue: z.array(
    z.object({
      charge_id: z.uuid(),
      game_id: z.uuid(),
      game_date: z.string(),
      days_overdue: z.number().int(),
      open_sen: sen,
    }),
  ),
  blocked: z.boolean(),
  owed_sen: sen,
});

const NO_PAY_STATUS: MyPayStatus = {
  holds: [],
  overdue: [],
  blocked: false,
  owedSen: 0,
};

/**
 * The caller's running holds (seconds left by the database clock), overdue
 * charges and whether they may book themselves (AC-32, AC-37, AC-38).
 * Empty for anyone who is not an active member.
 */
export async function getMyPayStatus(caller: Caller): Promise<MyPayStatus> {
  if (caller.kind !== "person" || caller.status !== "active") {
    return NO_PAY_STATUS;
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("my_pay_status");
  if (error) {
    throw new Error(`payments.pay_status_failed: ${error.code}`);
  }
  if (data === null) {
    return NO_PAY_STATUS;
  }
  const parsed = myPayStatusSchema.parse(data);
  return {
    holds: parsed.holds.map((hold) => ({
      ...toHold(hold),
      bookingId: hold.booking_id,
      gameId: hold.game_id,
    })),
    overdue: parsed.overdue.map((row) => ({
      chargeId: row.charge_id,
      gameId: row.game_id,
      gameDate: row.game_date,
      daysOverdue: row.days_overdue,
      openSen: row.open_sen,
    })),
    blocked: parsed.blocked,
    owedSen: parsed.owed_sen,
  };
}

/** The caller's own booking in a game and its money state (AC-8). */
export type MyBookingPay = {
  readonly bookingId: string;
  readonly state: PayState;
  readonly owedSen: number;
  readonly paidByName: string | undefined;
  readonly rejectReason: RejectReason | undefined;
  /** The booking ended in a late drop and still has its charge (spec 0011, AC-9). */
  readonly droppedLate: boolean;
};

/**
 * The money state of the caller's own booking in a game: the active one,
 * else a late drop that still has its charge. Undefined when neither.
 */
export async function getMyBookingPay(
  caller: Caller,
  gameId: string,
): Promise<MyBookingPay | undefined> {
  if (caller.kind !== "person" || caller.status !== "active") {
    return undefined;
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("my_booking_pay_state", {
    game_id: gameId,
  });
  if (error) {
    throw new Error(`payments.my_state_failed: ${error.code}`);
  }
  const row = data[0];
  if (row === undefined) {
    return undefined;
  }
  return {
    bookingId: row.booking_id,
    state: z.enum(PAY_STATES).parse(row.state),
    owedSen: Number(row.owed_sen),
    paidByName: row.paid_by_name ?? undefined,
    rejectReason: reason.parse(row.reject_reason),
    droppedLate: row.dropped_late === true,
  };
}

// ---------------------------------------------------------------------------
// Admin helpers
// ---------------------------------------------------------------------------

/**
 * The club's payment settings for the owner's form (AC-21), or undefined
 * for anyone else. The QR leaves only as a 5 minute link.
 */
export async function getPaymentSettings(caller: Caller): Promise<
  | {
      readonly payeeNames: readonly string[];
      readonly bankName: string;
      readonly bankAccountNo: string;
      readonly bankAccountHolder: string;
      readonly qrUrl: string | undefined;
      readonly payDueDays: number;
      readonly payBlockDays: number;
    }
  | undefined
> {
  if (
    caller.kind !== "person" ||
    caller.role !== "owner" ||
    caller.status !== "active"
  ) {
    return undefined;
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("clubs")
    .select(
      "payee_names, payment_qr_path, bank_name, bank_account_no, bank_account_holder, pay_due_days, pay_block_days",
    )
    .eq("id", caller.clubId)
    .single();
  if (error) {
    throw new Error(`payments.settings_failed: ${error.code}`);
  }
  return {
    payeeNames: data.payee_names,
    bankName: data.bank_name ?? "",
    bankAccountNo: data.bank_account_no ?? "",
    bankAccountHolder: data.bank_account_holder ?? "",
    qrUrl:
      data.payment_qr_path === null
        ? undefined
        : await signedReadUrl("club-assets", data.payment_qr_path),
    payDueDays: data.pay_due_days,
    payBlockDays: data.pay_block_days,
  };
}

/**
 * The person behind a member of the caller's club, for the admin money page
 * address, or undefined. Who may see their money is decided by getMoney.
 */
export async function personOfMember(
  caller: Caller,
  memberId: string,
): Promise<string | undefined> {
  if (caller.kind !== "person") {
    return undefined;
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("club_members")
    .select("person_id")
    .eq("id", memberId)
    .eq("club_id", caller.clubId)
    .maybeSingle();
  if (error) {
    throw new Error(`payments.member_failed: ${error.code}`);
  }
  return data?.person_id ?? undefined;
}

// ---------------------------------------------------------------------------
// Cash (child 2, AC-25, AC-27)
// ---------------------------------------------------------------------------

/** Someone the caller may name as having received cash. */
export type CashReceiver = {
  readonly personId: string;
  readonly name: string;
  readonly isSelf: boolean;
};

/**
 * Who the caller may name as having received cash (AC-25): for the owner,
 * himself and every active helper with cash; for a helper, only themselves.
 */
export async function getCashReceivers(
  caller: Caller,
): Promise<Read<readonly CashReceiver[]>> {
  if (caller.kind !== "person") {
    return { ok: false, error: "not_signed_in" };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("cash_receivers");
  if (error) {
    return failure(error, "cash_receivers");
  }
  const parsed = z
    .array(
      z.object({
        person_id: z.uuid(),
        display_name: optionalText,
        is_self: z.boolean(),
      }),
    )
    .parse(data);
  return {
    ok: true,
    data: parsed.map((row) => ({
      personId: row.person_id,
      name: row.display_name ?? "",
      isSelf: row.is_self,
    })),
  };
}

/** The kinds of line on a person's cash list. */
export const CASH_ENTRY_KINDS = ["cash_in", "refund", "handover"] as const;
export type CashEntryKind = (typeof CASH_ENTRY_KINDS)[number];

const cashPageSchema = z.object({
  is_owner: z.boolean(),
  people: z.array(
    z.object({
      person_id: z.uuid(),
      display_name: optionalText,
      held_sen: sen,
      is_owner: z.boolean(),
    }),
  ),
  entries: z
    .array(
      z.object({
        id: z.uuid(),
        kind: z.enum(CASH_ENTRY_KINDS),
        amount_sen: sen,
        at: z.string(),
        other_name: optionalText,
        reversed: z.boolean(),
      }),
    )
    .optional(),
});

/** One person and the cash they hold now. */
export type CashHolder = {
  readonly personId: string;
  readonly name: string;
  readonly heldSen: number;
  /** The owner's own row: what he holds, with no handover button. */
  readonly isOwner: boolean;
};

/** One line on a person's cash list, newest first. */
export type CashEntry = {
  readonly id: string;
  readonly kind: CashEntryKind;
  readonly amountSen: number;
  readonly at: string;
  /** The payer for cash taken or refunded, the owner for a handover. */
  readonly otherName: string;
  readonly reversed: boolean;
};

/** The cash page: who holds what, and one person's entries when asked. */
export type CashPage = {
  /** The caller is the owner: sees everyone and records handovers. */
  readonly isOwner: boolean;
  readonly holders: readonly CashHolder[];
  /** Set when one person is shown (always for a helper). */
  readonly entries: readonly CashEntry[] | undefined;
};

/**
 * The cash page (AC-27). The owner sees everyone holding cash, or one
 * person's entries when a person is named. A helper with cash sees only
 * their own held amount and entries.
 */
export async function getCashPage(
  caller: Caller,
  personId: string | undefined,
): Promise<Read<CashPage>> {
  if (caller.kind !== "person") {
    return { ok: false, error: "not_signed_in" };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("cash_held", {
    person_id: personId,
  });
  if (error) {
    return failure(error, "cash");
  }
  const parsed = cashPageSchema.parse(data);
  return {
    ok: true,
    data: {
      isOwner: parsed.is_owner,
      holders: parsed.people.map((row) => ({
        personId: row.person_id,
        name: row.display_name ?? "",
        heldSen: row.held_sen,
        isOwner: row.is_owner,
      })),
      entries: parsed.entries?.map((row) => ({
        id: row.id,
        kind: row.kind,
        amountSen: row.amount_sen,
        at: row.at,
        otherName: row.other_name ?? "",
        reversed: row.reversed,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// The Statement tab (spec 0008, AC-49 to AC-51), owner only
// ---------------------------------------------------------------------------

/** Rows per page of each Statement tab list (AC-51). */
export const STATEMENT_PAGE_SIZE = 30;

const statementViewSchema = z.object({
  imports: z.array(
    z.object({
      statement_id: z.uuid(),
      period_from: z.string(),
      period_to: z.string(),
      line_count: z.number().int(),
      created_at: z.string(),
      uploaded_by_name: optionalText,
    }),
  ),
  found_total: sen,
  found: z.array(
    z.object({
      proof_id: z.uuid(),
      status: z.enum(PROOF_STATUSES),
      sender_name: optionalText,
      posted_at: z.string(),
      amount_sen: sen,
      reference: optionalText,
      description: z.string(),
    }),
  ),
  missing_total: sen,
  missing: z.array(
    z.object({
      proof_id: z.uuid(),
      status: z.enum(PROOF_STATUSES),
      sender_name: optionalText,
      sender_member_id: optionalId,
      claimed_amount_sen: sen,
      amount_sen: sen.nullish().transform((value) => value ?? undefined),
      paid_at: optionalText,
    }),
  ),
  loose_total: sen,
  loose: z.array(
    z.object({
      line_id: z.uuid(),
      posted_at: z.string(),
      amount_sen: sen,
      reference: optionalText,
      description: z.string(),
      ambiguous: z.boolean(),
    }),
  ),
});

/** One imported statement and the days it covers. */
export type StatementImport = {
  readonly statementId: string;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly lineCount: number;
  readonly createdAt: string;
  readonly uploadedByName: string | undefined;
};

/** A receipt the bank statement confirms, with its line. */
export type MoneyFound = {
  readonly proofId: string;
  readonly status: ProofStatus;
  readonly senderName: string;
  readonly postedAt: string;
  readonly amountSen: number;
  readonly reference: string | undefined;
  readonly description: string;
};

/** A receipt paid inside an imported period with no line behind it. */
export type NoMoneyFound = {
  readonly proofId: string;
  readonly status: ProofStatus;
  readonly senderName: string;
  /** For the link to the sender's page, where an approval can be undone. */
  readonly senderMemberId: string | undefined;
  readonly claimedAmountSen: number;
  readonly amountSen: number | undefined;
  readonly paidAt: string | undefined;
};

/** A money in line no receipt matches. */
export type LooseLine = {
  readonly lineId: string;
  readonly postedAt: string;
  readonly amountSen: number;
  readonly reference: string | undefined;
  readonly description: string;
  /** Several receipts fit it and nothing tells them apart (AC-50). */
  readonly ambiguous: boolean;
};

/** Everything the Statement tab shows (AC-51). */
export type StatementView = {
  readonly imports: readonly StatementImport[];
  readonly foundTotal: number;
  readonly found: readonly MoneyFound[];
  readonly missingTotal: number;
  readonly missing: readonly NoMoneyFound[];
  readonly looseTotal: number;
  readonly loose: readonly LooseLine[];
};

/**
 * The Statement tab, owner only (AC-51): the imports, then receipts with
 * money found, receipts with no money found, and money with no receipt,
 * 30 a page each. Anyone else gets not_allowed.
 */
export async function getStatementView(
  caller: Caller,
  page: number,
): Promise<Read<StatementView>> {
  if (caller.kind !== "person") {
    return { ok: false, error: "not_signed_in" };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("statement_view", { page });
  if (error) {
    return failure(error, "statement");
  }
  const parsed = statementViewSchema.parse(data);
  return {
    ok: true,
    data: {
      imports: parsed.imports.map((row) => ({
        statementId: row.statement_id,
        periodFrom: row.period_from,
        periodTo: row.period_to,
        lineCount: row.line_count,
        createdAt: row.created_at,
        uploadedByName: row.uploaded_by_name,
      })),
      foundTotal: parsed.found_total,
      found: parsed.found.map((row) => ({
        proofId: row.proof_id,
        status: row.status,
        senderName: row.sender_name ?? "",
        postedAt: row.posted_at,
        amountSen: row.amount_sen,
        reference: row.reference,
        description: row.description,
      })),
      missingTotal: parsed.missing_total,
      missing: parsed.missing.map((row) => ({
        proofId: row.proof_id,
        status: row.status,
        senderName: row.sender_name ?? "",
        senderMemberId: row.sender_member_id,
        claimedAmountSen: row.claimed_amount_sen,
        amountSen: row.amount_sen,
        paidAt: row.paid_at,
      })),
      looseTotal: parsed.loose_total,
      loose: parsed.loose.map((row) => ({
        lineId: row.line_id,
        postedAt: row.posted_at,
        amountSen: row.amount_sen,
        reference: row.reference,
        description: row.description,
        ambiguous: row.ambiguous,
      })),
    },
  };
}
