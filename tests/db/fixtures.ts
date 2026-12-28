import { expect } from "vitest";
import { systemClient } from "./clients";

/**
 * Builders for the data model tests. Money rows can never be deleted, so
 * every test makes its own club and people instead of sharing rows. Balances
 * and reports are per club, so one test never sees another test's money.
 */

export const SEED_CLUB_ID = "00000000-0000-4000-8000-000000000014";

const system = systemClient();

type MemberKind = "account" | "managed" | "guest" | "walk_up";
type Pot = "social" | "team";

/** A new request id, as the server makes one per action. */
export function rid(): string {
  return crypto.randomUUID();
}

function shortId(): string {
  return crypto.randomUUID().slice(0, 8);
}

/** A phone number in the shape people_phone_check allows, unique per call. */
export function randomPhone(): string {
  const digits = Array.from({ length: 9 }, () =>
    Math.floor(Math.random() * 10),
  ).join("");
  return `+601${digits}`;
}

/** Fails the test with the database message when a call returned an error. */
export function must<
  R extends { data: unknown; error: { message: string } | null },
>(result: R): NonNullable<R["data"]> {
  expect(result.error?.message ?? null).toBeNull();
  return result.data as NonNullable<R["data"]>;
}

/** Checks that a call was refused with the named business error. */
export function expectRefused(
  result: { error: { message: string; code?: string } | null },
  name: string,
): void {
  expect(result.error?.message).toBe(name);
}

/** A new club with its own id and slug. */
export async function newClub(): Promise<string> {
  const id = shortId();
  const row = must(
    await system
      .from("clubs")
      .insert({ name: `Test club ${id}`, slug: `test-${id}` })
      .select("id")
      .single(),
  );
  return row.id;
}

/** A new person, a member of the club. No phone, so a merge may take them. */
export async function newMember(
  clubId: string,
  options: {
    readonly kind?: MemberKind;
    readonly responsiblePersonId?: string;
    readonly displayName?: string;
  } = {},
): Promise<string> {
  const person = must(
    await system
      .from("people")
      .insert({
        full_name: `Test ${shortId()}`,
        responsible_person_id: options.responsiblePersonId ?? null,
      })
      .select("id")
      .single(),
  );
  must(
    await system.from("club_members").insert({
      club_id: clubId,
      person_id: person.id,
      member_kind: options.kind ?? "account",
      display_name: options.displayName ?? `Member ${shortId()}`,
    }),
  );
  return person.id;
}

/**
 * A field and a 7 vs 7 game (2-3-1) with its 14 open spots, inserted
 * directly so data model tests need no signed in owner.
 */
export async function newGame(
  clubId: string,
): Promise<{ readonly gameId: string; readonly spotIds: readonly string[] }> {
  const field = must(
    await system
      .from("fields")
      .insert({ club_id: clubId, name: `Field ${shortId()}` })
      .select("id")
      .single(),
  );
  const game = must(
    await system
      .from("games")
      .insert({
        club_id: clubId,
        field_id: field.id,
        starts_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        players_per_side: 7,
        formation: "2-3-1",
        price_sen: 1500,
        player_limit: 14,
      })
      .select("id")
      .single(),
  );
  const spots = must(
    await system
      .from("spots")
      .insert(
        Array.from({ length: 14 }, (_, index) => ({
          club_id: clubId,
          game_id: game.id,
          slot_no: index + 1,
          role: "any",
        })),
      )
      .select("id, slot_no")
      .order("slot_no"),
  );
  return { gameId: game.id, spotIds: spots.map((spot) => spot.id) };
}

/** Calls api.system_add_charge for an adjustment (no booking needed). */
export function addCharge(
  clubId: string,
  personId: string,
  amountSen: number,
  options: {
    readonly pot?: Pot;
    readonly requestId?: string;
    readonly reason?: string;
  } = {},
) {
  return system.schema("api").rpc("system_add_charge", {
    request_id: options.requestId ?? rid(),
    club_id: clubId,
    person_id: personId,
    pot: options.pot ?? "social",
    kind: "adjustment",
    amount_sen: amountSen,
    reason: options.reason ?? "test charge",
  });
}

/** Adds a charge and returns its id and open amount, failing on any error. */
export async function charge(
  clubId: string,
  personId: string,
  amountSen: number,
  options: { readonly pot?: Pot } = {},
): Promise<{ readonly chargeId: string; readonly openSen: number }> {
  const data = must(await addCharge(clubId, personId, amountSen, options)) as {
    charge_id: string;
    open_sen: number;
  };
  return { chargeId: data.charge_id, openSen: data.open_sen };
}

type PaymentInput = {
  readonly direction?: "in" | "out";
  readonly method?: "transfer" | "qr" | "cash" | "grant";
  readonly receivedByPersonId?: string;
  readonly receivedAt?: string;
  readonly note?: string;
  readonly chargeIds?: readonly string[];
  readonly requestId?: string;
};

/** Calls api.system_record_payment. Defaults to money in by transfer. */
export function recordPayment(
  clubId: string,
  payerPersonId: string,
  amountSen: number,
  input: PaymentInput = {},
) {
  return system.schema("api").rpc("system_record_payment", {
    request_id: input.requestId ?? rid(),
    club_id: clubId,
    payer_person_id: payerPersonId,
    direction: input.direction ?? "in",
    method: input.method ?? "transfer",
    amount_sen: amountSen,
    received_by_person_id: input.receivedByPersonId,
    received_at: input.receivedAt,
    note: input.note,
    charge_ids: input.chargeIds ? [...input.chargeIds] : undefined,
  });
}

/** Records a payment and returns its id, failing on any error. */
export async function pay(
  clubId: string,
  payerPersonId: string,
  amountSen: number,
  input: PaymentInput = {},
): Promise<string> {
  const data = must(
    await recordPayment(clubId, payerPersonId, amountSen, input),
  ) as { payment_id: string };
  return data.payment_id;
}

/** What the payer owes and their unused credit in the club. */
export async function balance(
  clubId: string,
  personId: string,
): Promise<{ readonly owedSen: number; readonly creditSen: number }> {
  const rows = must(
    await system
      .schema("api")
      .rpc("system_balance", { club_id: clubId, person_id: personId }),
  );
  return { owedSen: rows[0].owed_sen, creditSen: rows[0].credit_sen };
}

/** The open amount of a charge, read from charge_states. */
export async function openSen(chargeId: string): Promise<number> {
  const row = must(
    await system
      .from("charge_states")
      .select("open_sen")
      .eq("charge_id", chargeId)
      .single(),
  );
  return row.open_sen ?? 0;
}

/** AC-7: a payer never owes money and holds unused credit at the same time. */
export async function expectNeverBothOwedAndCredit(
  clubId: string,
  personIds: readonly string[],
): Promise<void> {
  for (const personId of personIds) {
    const { owedSen, creditSen } = await balance(clubId, personId);
    expect(owedSen > 0 && creditSen > 0).toBe(false);
  }
}
