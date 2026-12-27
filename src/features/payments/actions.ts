"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCaller } from "@/lib/auth/caller";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { removeObject, signedUpload, type SignedUpload } from "@/lib/storage";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { trackEvent } from "@/lib/track";
import { targetsForDatabase, type Allocated } from "./lib/states";
import {
  getCashReceivers,
  getPayScreen,
  getProofDetail,
  searchPayMembers as searchPayMembersRead,
  type CashReceiver,
  type PayScreen,
  type ProofDetail,
} from "./queries";
import {
  approveProofSchema,
  payPreviewSchema,
  proofIdSchema,
  recordCashSchema,
  recordHandoverSchema,
  rejectProofSchema,
  savePaymentSettingsSchema,
  searchPayMembersSchema,
  setBlockExemptSchema,
  sendProofSchema,
  startUploadSchema,
  withdrawProofSchema,
  type ApproveProofInput,
  type PayPreviewInput,
  type ProofIdInput,
  type RecordCashInput,
  type RecordHandoverInput,
  type RejectProofInput,
  type SavePaymentSettingsInput,
  type SetBlockExemptInput,
  type SearchPayMembersInput,
  type SendProofInput,
  type StartUploadInput,
  type WithdrawProofInput,
} from "./schemas";

/** A visitor never reaches a wrapper: they get not_signed_in here. */
async function signedIn(): Promise<boolean> {
  return (await getCaller()).kind === "person";
}

/**
 * Every money screen reads again after a payment write: the pay screen, the
 * money pages, the queue, the owed list and the game pages. Open screens of
 * other people learn it from the payments live signal (umbrella).
 */
function refreshMoneyPages(): void {
  revalidatePath("/", "layout");
}

const uploadResultSchema = z.object({
  pending_upload_id: z.uuid(),
  path: z.string(),
  bucket: z.enum(["receipts", "club-assets"]),
});

/** Where the browser sends the picture, and the pending upload to send with it. */
export type UploadStarted = SignedUpload & { readonly pendingUploadId: string };

/**
 * The first step of the two step upload (spec 0001, AC-4): Postgres saves a
 * pending upload with a path it made, then this makes a one time upload
 * link for that path only. The fingerprint is of the original picture.
 */
export async function startUpload(
  input: StartUploadInput,
): Promise<ActionResult<UploadStarted>> {
  const parsed = startUploadSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("start_upload", parsed.data);
  if (error) {
    return failFromDatabase(error, "startUpload");
  }
  const started = uploadResultSchema.parse(data);
  const link = await signedUpload(started.bucket, started.path);
  return ok({ ...link, pendingUploadId: started.pending_upload_id });
}

const sendResultSchema = z.object({
  proof_id: z.uuid(),
  dropped_booking_ids: z.array(z.uuid()),
});

/** A sent receipt, and the bookings that were dropped because they ended meanwhile. */
export type ProofSent = {
  readonly proofId: string;
  readonly droppedBookingIds: readonly string[];
};

/**
 * "I've paid" (AC-4, AC-5): records the uploaded picture as a receipt with
 * its amount and what it covers. The screen shows "Sent" only after this
 * returns ok. The request id is made when the screen opens, so Retry never
 * makes a second receipt.
 */
export async function sendProof(
  input: SendProofInput,
): Promise<ActionResult<ProofSent>> {
  const parsed = sendProofSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("send_proof", {
    request_id: parsed.data.requestId,
    pending_upload_id: parsed.data.pendingUploadId,
    method: parsed.data.method,
    claimed_amount_sen: parsed.data.claimedAmountSen,
    targets: targetsForDatabase(parsed.data.targets),
    sender_person_id: parsed.data.senderPersonId,
  });
  if (error) {
    trackEvent("proof_send_failed", { error: error.message });
    return failFromDatabase(error, "sendProof");
  }

  const sent = sendResultSchema.parse(data);
  trackEvent("proof_sent", { method: parsed.data.method });
  refreshMoneyPages();
  return ok({
    proofId: sent.proof_id,
    droppedBookingIds: sent.dropped_booking_ids,
  });
}

/** Withdraws a waiting receipt, for its sender or the admin who attached it (AC-7). */
export async function withdrawProof(
  input: WithdrawProofInput,
): Promise<ActionResult<undefined>> {
  const parsed = withdrawProofSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("withdraw_proof", {
    request_id: parsed.data.requestId,
    proof_id: parsed.data.proofId,
    version: parsed.data.version,
  });
  if (error) {
    return failFromDatabase(error, "withdrawProof");
  }
  trackEvent("proof_withdrawn");
  refreshMoneyPages();
  return ok(undefined);
}

const allocatedSchema = z.object({
  charge_id: z.uuid(),
  person_id: z.uuid(),
  booking_id: z
    .uuid()
    .nullish()
    .transform((value) => value ?? undefined),
  amount_sen: z.number().int(),
  display_name: z
    .string()
    .nullish()
    .transform((value) => value ?? undefined),
  starts_at: z
    .string()
    .nullish()
    .transform((value) => value ?? undefined),
});

const approveResultSchema = z.object({
  allocated: z.array(allocatedSchema),
  credit_sen: z.coerce.number().int(),
  sender_name: z
    .string()
    .nullish()
    .transform((value) => value ?? undefined),
  activity_id: z.uuid(),
});

/** What an approval did with the money, for the result sentence (AC-10). */
export type ProofApproved = {
  readonly allocated: readonly Allocated[];
  readonly creditSen: number;
  readonly senderName: string | undefined;
  readonly activityId: string;
};

/**
 * Approves a waiting receipt with the amount really received (AC-10,
 * AC-11): one "in" payment covers what the receipt names, in order; a short
 * amount leaves the rest owed and an amount over becomes the sender's
 * credit. Postgres refuses a stale screen (proof_changed) and own money.
 */
export async function approveProof(
  input: ApproveProofInput,
): Promise<ActionResult<ProofApproved>> {
  const parsed = approveProofSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("approve_proof", {
    request_id: parsed.data.requestId,
    proof_id: parsed.data.proofId,
    version: parsed.data.version,
    amount_sen: parsed.data.amountSen,
  });
  if (error) {
    return failFromDatabase(error, "approveProof");
  }

  const result = approveResultSchema.parse(data);
  trackEvent("proof_approved");
  refreshMoneyPages();
  return ok({
    allocated: result.allocated.map((row) => ({
      chargeId: row.charge_id,
      personId: row.person_id,
      bookingId: row.booking_id,
      amountSen: row.amount_sen,
      name: row.display_name,
      startsAt: row.starts_at,
    })),
    creditSen: result.credit_sen,
    senderName: result.sender_name,
    activityId: result.activity_id,
  });
}

/** Rejects a waiting receipt with one reason from the fixed list (AC-12). */
export async function rejectProof(
  input: RejectProofInput,
): Promise<ActionResult<{ readonly activityId: string }>> {
  const parsed = rejectProofSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("reject_proof", {
    request_id: parsed.data.requestId,
    proof_id: parsed.data.proofId,
    version: parsed.data.version,
    reason: parsed.data.reason,
  });
  if (error) {
    return failFromDatabase(error, "rejectProof");
  }
  trackEvent("proof_rejected", { reason: parsed.data.reason });
  refreshMoneyPages();
  return ok({
    activityId: z.object({ activity_id: z.uuid() }).parse(data).activity_id,
  });
}

/**
 * Saves the club's payment settings, owner only (AC-21). Every field is
 * sent; a replaced or removed QR picture is then removed through the
 * Storage API.
 */
export async function savePaymentSettings(
  input: SavePaymentSettingsInput,
): Promise<ActionResult<undefined>> {
  const parsed = savePaymentSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("save_payment_settings", {
    request_id: parsed.data.requestId,
    payee_names: parsed.data.payeeNames,
    bank_name: parsed.data.bankName,
    bank_account_no: parsed.data.bankAccountNo,
    bank_account_holder: parsed.data.bankAccountHolder,
    qr_pending_upload_id: parsed.data.qrPendingUploadId,
    remove_qr: parsed.data.removeQr,
    pay_due_days: parsed.data.payDueDays,
    pay_block_days: parsed.data.payBlockDays,
  });
  if (error) {
    return failFromDatabase(error, "savePaymentSettings");
  }

  const oldQr = z
    .object({ old_qr_path: z.string().optional() })
    .parse(data).old_qr_path;
  if (oldQr !== undefined) {
    await removeObject("club-assets", oldQr);
  }
  trackEvent("payment_settings_saved");
  refreshMoneyPages();
  return ok(undefined);
}

/**
 * What the chosen targets owe now, so the pay screen's amount follows the
 * cover choice (AC-2). A read: it changes nothing.
 */
export async function previewPay(
  input: PayPreviewInput,
): Promise<ActionResult<PayScreen>> {
  const parsed = payPreviewSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  const read = await getPayScreen(
    await getCaller(),
    undefined,
    parsed.data.personId,
    parsed.data.targets,
  );
  return read.ok
    ? ok(read.data)
    : failFromDatabase({ code: "P0001", message: read.error }, "previewPay");
}

/** Active members by name for "Add a person": names only (AC-2). A read. */
export async function searchPayMembers(
  input: SearchPayMembersInput,
): Promise<
  ActionResult<readonly { readonly personId: string; readonly name: string }[]>
> {
  const parsed = searchPayMembersSchema.safeParse(input);
  if (!parsed.success) {
    return ok([]);
  }
  return ok(await searchPayMembersRead(await getCaller(), parsed.data.search));
}

const cashResultSchema = z.object({
  allocated: z.array(allocatedSchema),
  credit_sen: z.coerce.number().int(),
  payer_name: z
    .string()
    .nullish()
    .transform((value) => value ?? undefined),
  received_by_name: z
    .string()
    .nullish()
    .transform((value) => value ?? undefined),
  activity_id: z.uuid(),
});

/** What a cash entry did with the money, for the result sentence (AC-23). */
export type CashRecorded = {
  readonly allocated: readonly Allocated[];
  readonly creditSen: number;
  readonly payerName: string | undefined;
  readonly receivedByName: string | undefined;
  readonly activityId: string;
};

/**
 * "Paid cash" (AC-23 to AC-26): one cash payment from the payer, held by
 * whoever received it. With a booking it covers that booking first, with a
 * receipt it covers what the receipt names and closes the receipt, else it
 * covers the payer's balance oldest first. Postgres checks the cash power
 * over the payer and refuses own money.
 */
export async function recordCash(
  input: RecordCashInput,
): Promise<ActionResult<CashRecorded>> {
  const parsed = recordCashSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("record_cash", {
    request_id: parsed.data.requestId,
    payer_person_id: parsed.data.payerPersonId,
    amount_sen: parsed.data.amountSen,
    booking_id: parsed.data.bookingId,
    proof_id: parsed.data.proofId,
    received_by_person_id: parsed.data.receivedByPersonId,
  });
  if (error) {
    return failFromDatabase(error, "recordCash");
  }

  const result = cashResultSchema.parse(data);
  trackEvent("cash_recorded", {
    from:
      parsed.data.proofId !== undefined
        ? "queue"
        : parsed.data.bookingId !== undefined
          ? "board"
          : "money",
  });
  refreshMoneyPages();
  return ok({
    allocated: result.allocated.map((row) => ({
      chargeId: row.charge_id,
      personId: row.person_id,
      bookingId: row.booking_id,
      amountSen: row.amount_sen,
      name: row.display_name,
      startsAt: row.starts_at,
    })),
    creditSen: result.credit_sen,
    payerName: result.payer_name,
    receivedByName: result.received_by_name,
    activityId: result.activity_id,
  });
}

/**
 * "Received from {helper}" (AC-28): the owner records cash a helper handed
 * over, never more than they hold. Owner only.
 */
export async function recordHandover(
  input: RecordHandoverInput,
): Promise<ActionResult<{ readonly activityId: string }>> {
  const parsed = recordHandoverSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("record_handover", {
    request_id: parsed.data.requestId,
    from_person_id: parsed.data.fromPersonId,
    amount_sen: parsed.data.amountSen,
    note: parsed.data.note,
  });
  if (error) {
    return failFromDatabase(error, "recordHandover");
  }
  trackEvent("cash_handed_over");
  refreshMoneyPages();
  return ok({
    activityId: z.object({ activity_id: z.uuid() }).parse(data).activity_id,
  });
}

/**
 * Turns a player's booking exception on (with a note) or off, so they may
 * keep booking while they owe (AC-40). The owner, or a helper with payments
 * over that player; never on oneself.
 */
export async function setBlockExempt(
  input: SetBlockExemptInput,
): Promise<ActionResult<{ readonly activityId: string }>> {
  const parsed = setBlockExemptSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      input.on === true && (input.note ?? "").trim() === ""
        ? "reason_required"
        : "invalid_input",
    );
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("set_block_exempt", {
    request_id: parsed.data.requestId,
    person_id: parsed.data.personId,
    on: parsed.data.on,
    note: parsed.data.on ? parsed.data.note : undefined,
  });
  if (error) {
    return failFromDatabase(error, "setBlockExempt");
  }
  trackEvent("block_exempt_changed");
  refreshMoneyPages();
  return ok({
    activityId: z.object({ activity_id: z.uuid() }).parse(data).activity_id,
  });
}

/** Who the caller may name as having received cash (AC-25). A read. */
export async function loadCashReceivers(): Promise<
  ActionResult<readonly CashReceiver[]>
> {
  const read = await getCashReceivers(await getCaller());
  return read.ok
    ? ok(read.data)
    : failFromDatabase(
        { code: "P0001", message: read.error },
        "loadCashReceivers",
      );
}

/** One receipt for the queue's detail view (AC-9). A read. */
export async function loadProofDetail(
  input: ProofIdInput,
): Promise<ActionResult<ProofDetail>> {
  const parsed = proofIdSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  const read = await getProofDetail(await getCaller(), parsed.data.proofId);
  return read.ok
    ? ok(read.data)
    : failFromDatabase(
        { code: "P0001", message: read.error },
        "loadProofDetail",
      );
}
