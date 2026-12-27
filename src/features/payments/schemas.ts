import { z } from "zod";
import { MAX_PRICE_SEN } from "@/lib/money";

/** The two ways to pay on the pay screen, in tab order (AC-1). */
export const PAY_METHODS = ["qr", "transfer"] as const;
export type PayMethod = (typeof PAY_METHODS)[number];

/** The fixed reasons a receipt is rejected for (AC-12), in list order. */
export const REJECT_REASONS = [
  "amount_mismatch",
  "unreadable",
  "wrong_account",
  "already_used",
  "no_money_arrived",
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

/** A booking's money state, worked out by app.booking_pay_states (umbrella). */
export const PAY_STATES = [
  "free",
  "paid",
  "paid_credit",
  "proof_sent",
  "rejected",
  "unpaid",
] as const;
export type PayState = (typeof PAY_STATES)[number];

/** A proof's own status. */
export const PROOF_STATUSES = [
  "sent",
  "approved",
  "rejected",
  "withdrawn",
] as const;
export type ProofStatus = (typeof PROOF_STATUSES)[number];

/** The most targets one receipt covers (AC-2). */
export const MAX_TARGETS = 10;

/** The most payee names the club keeps (AC-21). */
export const MAX_PAYEE_NAMES = 5;

/** "Payment due after" in days (AC-36). */
export const PAY_DUE_DAYS = { min: 1, max: 30, fallback: 3 } as const;

/** "Booking blocked after" in days, always above the due days (AC-36). */
export const PAY_BLOCK_DAYS = { max: 60, fallback: 10 } as const;

const amountSen = z.number().int().min(1).max(MAX_PRICE_SEN);

/** One thing a receipt covers. */
export const proofTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("booking"), bookingId: z.uuid() }),
  z.object({ kind: z.literal("person"), personId: z.uuid() }),
  z.object({ kind: z.literal("balance") }),
]);

export type ProofTarget = z.infer<typeof proofTargetSchema>;

const targetsSchema = z.array(proofTargetSchema).min(1).max(MAX_TARGETS);

/** The first step of the two step upload (spec 0001): a path and a link. */
export const startUploadSchema = z.object({
  purpose: z.enum(["receipt", "club_qr"]),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  ext: z.enum(["jpg", "webp"]),
});

export type StartUploadInput = z.input<typeof startUploadSchema>;

/**
 * "I've paid" (AC-4, AC-5): the uploaded picture, the tab open, the amount
 * and what it covers. The request id is made when the screen opens and sent
 * again by Retry, so a retry never makes a second proof.
 */
export const sendProofSchema = z.object({
  requestId: z.uuid(),
  pendingUploadId: z.uuid(),
  method: z.enum(PAY_METHODS),
  claimedAmountSen: amountSen,
  targets: targetsSchema,
  /** Set when an admin attaches a receipt for a player (AC-6). */
  senderPersonId: z.uuid().optional(),
});

export type SendProofInput = z.input<typeof sendProofSchema>;

/** Withdraw a waiting receipt (AC-7). */
export const withdrawProofSchema = z.object({
  requestId: z.uuid(),
  proofId: z.uuid(),
  version: z.number().int().min(1),
});

export type WithdrawProofInput = z.input<typeof withdrawProofSchema>;

/** Approve with the amount really received (AC-10). */
export const approveProofSchema = z.object({
  requestId: z.uuid(),
  proofId: z.uuid(),
  version: z.number().int().min(1),
  amountSen,
});

export type ApproveProofInput = z.input<typeof approveProofSchema>;

/** Reject with one reason from the fixed list (AC-12). */
export const rejectProofSchema = z.object({
  requestId: z.uuid(),
  proofId: z.uuid(),
  version: z.number().int().min(1),
  reason: z.enum(REJECT_REASONS),
});

export type RejectProofInput = z.input<typeof rejectProofSchema>;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === "" ? undefined : value))
    .optional();

/** Account numbers: digits and spaces, 6 to 20 digits (AC-21). */
export function isAccountNumber(value: string): boolean {
  const digits = value.replaceAll(" ", "");
  return /^[0-9 ]+$/.test(value) && digits.length >= 6 && digits.length <= 20;
}

/**
 * The club's payment settings (AC-21). Every field is sent on each save;
 * an empty bank field clears it. No QR upload and remove false keeps the QR.
 */
export const savePaymentSettingsSchema = z
  .object({
    requestId: z.uuid(),
    payeeNames: z.array(z.string().trim().min(1).max(80)).max(MAX_PAYEE_NAMES),
    bankName: optionalText(80),
    bankAccountNo: optionalText(40).refine(
      (value) => value === undefined || isAccountNumber(value),
    ),
    bankAccountHolder: optionalText(80),
    qrPendingUploadId: z.uuid().optional(),
    removeQr: z.boolean(),
    payDueDays: z.number().int().min(PAY_DUE_DAYS.min).max(PAY_DUE_DAYS.max),
    payBlockDays: z.number().int().max(PAY_BLOCK_DAYS.max),
  })
  .refine((value) => !(value.removeQr && value.qrPendingUploadId !== undefined))
  .refine((value) => value.payBlockDays > value.payDueDays);

export type SavePaymentSettingsInput = z.input<
  typeof savePaymentSettingsSchema
>;

/** What the chosen targets owe now, as the pay screen's amount follows them (AC-2). */
export const payPreviewSchema = z.object({
  personId: z.uuid().optional(),
  targets: z.array(proofTargetSchema).max(MAX_TARGETS),
});

export type PayPreviewInput = z.input<typeof payPreviewSchema>;

/** A name typed in "Add a person" (AC-2). */
export const searchPayMembersSchema = z.object({
  search: z.string().trim().min(1).max(40),
});

export type SearchPayMembersInput = z.input<typeof searchPayMembersSchema>;

/**
 * "Paid cash" (AC-23, AC-24): one cash payment from the payer. A booking
 * covers that booking first; a proof covers its targets and closes it;
 * neither covers the payer's balance. The owner may name who received it
 * (AC-25); left out, it is the caller.
 */
export const recordCashSchema = z
  .object({
    requestId: z.uuid(),
    payerPersonId: z.uuid(),
    amountSen,
    bookingId: z.uuid().optional(),
    proofId: z.uuid().optional(),
    receivedByPersonId: z.uuid().optional(),
  })
  .refine(
    (value) => !(value.bookingId !== undefined && value.proofId !== undefined),
  );

export type RecordCashInput = z.input<typeof recordCashSchema>;

/** The longest note a booking exception carries (AC-40). */
export const MAX_EXEMPT_NOTE = 200;

/** The booking exception for one player who owes (AC-40): a note to turn it on. */
export const setBlockExemptSchema = z
  .object({
    requestId: z.uuid(),
    personId: z.uuid(),
    on: z.boolean(),
    note: optionalText(MAX_EXEMPT_NOTE),
  })
  .refine((value) => !value.on || value.note !== undefined);

export type SetBlockExemptInput = z.input<typeof setBlockExemptSchema>;

/** The longest note a handover carries (AC-28). */
export const MAX_HANDOVER_NOTE = 200;

/** "Received from {helper}" (AC-28): cash a helper gave the owner. */
export const recordHandoverSchema = z.object({
  requestId: z.uuid(),
  fromPersonId: z.uuid(),
  amountSen,
  note: optionalText(MAX_HANDOVER_NOTE),
});

export type RecordHandoverInput = z.input<typeof recordHandoverSchema>;

/** One proof, for the detail view and its picture. */
export const proofIdSchema = z.object({ proofId: z.uuid() });

export type ProofIdInput = z.input<typeof proofIdSchema>;

/** The pay screen's address: /pay?booking=<id>&person=<id> (AC-1, AC-6). */
export const payAddressSchema = z.object({
  booking: z.uuid().optional(),
  person: z.uuid().optional(),
});

/** A list page number from the address, 0 when missing or wrong. Pure. */
export function pageFromAddress(value: unknown): number {
  const text = typeof value === "string" ? value : "";
  const page = Number.parseInt(text, 10);
  return Number.isSafeInteger(page) && page > 0 && page < 10_000 ? page - 1 : 0;
}
