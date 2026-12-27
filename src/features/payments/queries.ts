import "server-only";
import { z } from "zod";
import type { Caller } from "@/lib/auth/caller";
import { signedReadUrl, signedReadUrls } from "@/lib/storage";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { qrFileName, targetsForDatabase } from "./lib/states";
import {
  PAY_METHODS,
  PAY_STATES,
  PROOF_STATUSES,
  REJECT_REASONS,
  type PayMethod,
  type PayState,
  type ProofStatus,
  type ProofTarget,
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
  targets: targetsSchema,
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
  readonly targets: readonly TargetView[];
  /** A 5 minute link to the picture, or undefined when it can not be made. */
  readonly imageUrl: string | undefined;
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
    targets: row.targets,
    imageUrl: urls.get(row.path),
  };
}

const queueSchema = z.object({
  total: sen,
  rows: z.array(proofRowSchema),
});

/** One page of the queue and how many receipts wait in all. */
export type ProofQueue = {
  readonly total: number;
  readonly rows: readonly ProofRow[];
};

/** Every waiting receipt of the club, oldest first, 20 a page (AC-9). */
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
    parsed.rows.map((row) => row.path),
  );
  return {
    ok: true,
    data: {
      total: parsed.total,
      rows: parsed.rows.map((row) => toProofRow(row, urls)),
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
  waiting_proof_id: optionalId,
  can_add_receipt: z.boolean(),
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
  readonly owedSen: number;
  readonly paidByName: string | undefined;
  readonly method: "transfer" | "qr" | "cash" | "grant" | undefined;
  /** A waiting receipt the caller may open. */
  readonly waitingProofId: string | undefined;
  readonly canAddReceipt: boolean;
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
        state: row.state,
        rejectReason: row.reject_reason,
        owedSen: row.owed_sen,
        paidByName: row.paid_by_name,
        method: row.method,
        waitingProofId: row.waiting_proof_id,
        canAddReceipt: row.can_add_receipt,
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
  owed_sen: sen,
  credit_sen: sen,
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
  readonly owedSen: number;
  readonly creditSen: number;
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
      owedSen: parsed.owed_sen,
      creditSen: parsed.credit_sen,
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

/** The caller's own booking in a game and its money state (AC-8). */
export type MyBookingPay = {
  readonly bookingId: string;
  readonly state: PayState;
  readonly owedSen: number;
  readonly paidByName: string | undefined;
  readonly rejectReason: RejectReason | undefined;
};

/** The money state of the caller's own booking in a game, or undefined. */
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
      "payee_names, payment_qr_path, bank_name, bank_account_no, bank_account_holder",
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
