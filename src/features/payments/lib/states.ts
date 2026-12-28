import type {
  PayState,
  ProofTarget,
  RejectReason,
} from "@/features/payments/schemas";

/**
 * Pure helpers for the payment screens (spec 0008): which words a money
 * state shows, how an approval's result reads, and how targets compare.
 */

/** What a booking's money state shows (AC-8). Undefined for a free booking. */
export type PayStateLabel =
  | { readonly kind: "unpaid" }
  | { readonly kind: "proofSent" }
  | { readonly kind: "rejected"; readonly reason: RejectReason | undefined }
  | { readonly kind: "paid" }
  | { readonly kind: "paidCredit" }
  | { readonly kind: "paidBy"; readonly name: string };

/** The label of a state. "Paid by" wins over "Paid" when someone else paid. Pure. */
export function payStateLabel(
  state: PayState,
  paidByName: string | undefined,
  rejectReason: RejectReason | undefined,
): PayStateLabel | undefined {
  switch (state) {
    case "free":
      return undefined;
    case "unpaid":
      return { kind: "unpaid" };
    case "proof_sent":
      return { kind: "proofSent" };
    case "rejected":
      return { kind: "rejected", reason: rejectReason };
    case "paid":
      return paidByName === undefined
        ? { kind: "paid" }
        : { kind: "paidBy", name: paidByName };
    case "paid_credit":
      return { kind: "paidCredit" };
  }
}

/** True for the states the board counts as paid (AC-17). Pure. */
export function countsAsPaid(state: PayState): boolean {
  return state === "paid" || state === "paid_credit";
}

/** One live allocation an approval made, as the wrapper returns it. */
export type Allocated = {
  readonly chargeId: string;
  readonly personId: string;
  readonly bookingId: string | undefined;
  readonly amountSen: number;
  readonly name: string | undefined;
  readonly startsAt: string | undefined;
};

/** One part of the approval sentence: money to one person's game or balance. */
export type ApprovalPart = {
  readonly name: string | undefined;
  readonly startsAt: string | undefined;
  readonly amountSen: number;
};

/**
 * The parts of "RM 20.00 to Ali's game, RM 5.00 credit for Ali" (AC-10):
 * the allocations summed per person and game, in the order they were made.
 * The credit part is the payment's unused money after credit use. Pure.
 */
export function approvalParts(
  allocated: readonly Allocated[],
): readonly ApprovalPart[] {
  const keyOf = (item: Allocated) => `${item.personId}|${item.bookingId ?? ""}`;
  const order = [...new Set(allocated.map(keyOf))];
  return order.map((key) => {
    const items = allocated.filter((item) => keyOf(item) === key);
    const first = items[0];
    return {
      name: first?.name,
      startsAt: first?.startsAt,
      amountSen: items.reduce((sum, item) => sum + item.amountSen, 0),
    };
  });
}

/** A stable key for a target, so a list never holds the same one twice. Pure. */
export function targetKey(target: ProofTarget): string {
  switch (target.kind) {
    case "booking":
      return `booking:${target.bookingId}`;
    case "person":
      return `person:${target.personId}`;
    case "balance":
      return "balance";
  }
}

/** The targets with one added at the end, unless it is already there or the list is full. Pure. */
export function addTarget(
  targets: readonly ProofTarget[],
  target: ProofTarget,
  max: number,
): readonly ProofTarget[] {
  const key = targetKey(target);
  return targets.some((item) => targetKey(item) === key) ||
    targets.length >= max
    ? targets
    : [...targets, target];
}

/** The targets without one. Pure. */
export function removeTarget(
  targets: readonly ProofTarget[],
  key: string,
): readonly ProofTarget[] {
  return targets.filter((item) => targetKey(item) !== key);
}

/** The amount field: what the targets owe until the player types, then what they typed (AC-2). Pure. */
export function shownAmount(
  edited: boolean,
  typed: string,
  owedText: string,
): string {
  return edited ? typed : owedText;
}

/** A target as the api wrappers take it (a jsonb object). */
export type DatabaseTarget = { [key: string]: string };

/**
 * The targets as the api wrappers take them. A plain array, because the
 * database client's Json type does not take a readonly one. Pure.
 */
export function targetsForDatabase(
  targets: readonly ProofTarget[],
): DatabaseTarget[] {
  return targets.map((target): DatabaseTarget => {
    switch (target.kind) {
      case "booking":
        return { kind: "booking", booking_id: target.bookingId };
      case "person":
        return { kind: "person", person_id: target.personId };
      case "balance":
        return { kind: "balance" };
    }
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Targets as one address value, for "Send again" (AC-12):
 * "b.<booking id>~p.<person id>~balance". Pure.
 */
export function coverParam(targets: readonly ProofTarget[]): string {
  return targets
    .map((target) => {
      switch (target.kind) {
        case "booking":
          return `b.${target.bookingId}`;
        case "person":
          return `p.${target.personId}`;
        case "balance":
          return "balance";
      }
    })
    .join("~");
}

/** The targets in a "cover" address value; anything unreadable is left out. Pure. */
export function targetsFromCover(
  value: unknown,
  max: number,
): readonly ProofTarget[] {
  if (typeof value !== "string" || value === "") {
    return [];
  }
  return value
    .split("~")
    .flatMap((part): readonly ProofTarget[] => {
      if (part === "balance") {
        return [{ kind: "balance" }];
      }
      const id = part.slice(2);
      if (!UUID.test(id)) {
        return [];
      }
      return part.startsWith("b.")
        ? [{ kind: "booking", bookingId: id }]
        : part.startsWith("p.")
          ? [{ kind: "person", personId: id }]
          : [];
    })
    .reduce<readonly ProofTarget[]>(
      (list, target) => addTarget(list, target, max),
      [],
    );
}

/** The file name "Save QR" downloads (AC-22). Pure. */
export function qrFileName(path: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "png";
  return `14-jalur-pay-qr.${ext}`;
}
