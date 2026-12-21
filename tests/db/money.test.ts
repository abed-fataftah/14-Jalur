import { describe, expect, it } from "vitest";
import { systemClient } from "./clients";
import {
  addCharge,
  balance,
  charge,
  expectNeverBothOwedAndCredit,
  expectRefused,
  must,
  newClub,
  newMember,
  openSen,
  pay,
  recordPayment,
  rid,
} from "./fixtures";

// Spec 0002: charges, payments, allocations, balances and the request log.
const system = systemClient();

async function allocationsOn(chargeId: string) {
  return must(
    await system
      .from("allocations")
      .select(
        "payment_id, amount_sen, source, club_id, actor_kind, actor_person_id",
      )
      .eq("charge_id", chargeId),
  );
}

describe("money rows are final (AC-4)", () => {
  it("refuses update and delete on charges, payments, allocations and payment_draws", async () => {
    const clubId = await newClub();
    const personId = await newMember(clubId);
    const { chargeId } = await charge(clubId, personId, 1500);
    const paymentId = await pay(clubId, personId, 3000);
    await pay(clubId, personId, 500, { direction: "out" });
    const tables = [
      ["charges", "id", chargeId],
      ["payments", "id", paymentId],
      ["allocations", "charge_id", chargeId],
      ["payment_draws", "source_payment_id", paymentId],
    ] as const;

    for (const [table, column, id] of tables) {
      const update = await system
        .from(table)
        .update({ actor_kind: "system" })
        .eq(column as "id", id);
      const remove = await system
        .from(table)
        .delete()
        .eq(column as "id", id);

      expect(update.error?.message, `update ${table}`).toBe(
        "money_rows_are_final",
      );
      expect(remove.error?.message, `delete ${table}`).toBe(
        "money_rows_are_final",
      );
    }
  });

  it("fills id and created_at in the database, and marks the system as the actor", async () => {
    const clubId = await newClub();
    const personId = await newMember(clubId);
    const { chargeId } = await charge(clubId, personId, 1500);
    const paymentId = await pay(clubId, personId, 1500);

    const chargeRow = must(
      await system
        .from("charges")
        .select("created_at, actor_kind, actor_person_id")
        .eq("id", chargeId)
        .single(),
    );
    const paymentRow = must(
      await system
        .from("payments")
        .select("created_at, actor_kind, actor_person_id")
        .eq("id", paymentId)
        .single(),
    );
    const [allocation] = await allocationsOn(chargeId);

    for (const row of [chargeRow, paymentRow]) {
      expect(row.created_at).toEqual(expect.any(String));
      expect(row.actor_kind).toBe("system");
      expect(row.actor_person_id).toBeNull();
    }
    expect(allocation.actor_kind).toBe("system");
    expect(allocation.actor_person_id).toBeNull();
  });
});

describe("charges and payments (AC-5, AC-6)", () => {
  it("settles a charge with an equal payment: owed 0, credit 0, open 0", async () => {
    const clubId = await newClub();
    const personId = await newMember(clubId);
    const { chargeId } = await charge(clubId, personId, 1500);

    await pay(clubId, personId, 1500);

    expect(await balance(clubId, personId)).toEqual({
      owedSen: 0,
      creditSen: 0,
    });
    expect(await openSen(chargeId)).toBe(0);
  });

  it("stores the charge amount and pot exactly as given", async () => {
    const clubId = await newClub();
    const personId = await newMember(clubId);

    const { chargeId } = await charge(clubId, personId, 1234, { pot: "team" });

    const row = must(
      await system
        .from("charges")
        .select("amount_sen, pot")
        .eq("id", chargeId)
        .single(),
    );
    expect(row).toEqual({ amount_sen: 1234, pot: "team" });
  });

  it.each([0, -100])(
    "refuses a charge of %i sen with invalid_amount",
    async (amount) => {
      const clubId = await newClub();
      const personId = await newMember(clubId);

      const result = await addCharge(clubId, personId, amount);

      expectRefused(result, "invalid_amount");
    },
  );

  it("refuses a pot that is not social or team with invalid_input (AC-11)", async () => {
    const clubId = await newClub();
    const personId = await newMember(clubId);

    const result = await addCharge(clubId, personId, 1500, {
      pot: "drinks" as "social",
    });

    expectRefused(result, "invalid_input");
  });

  it("refuses an adjustment without a reason", async () => {
    const clubId = await newClub();
    const personId = await newMember(clubId);

    const result = await addCharge(clubId, personId, 1500, { reason: "  " });

    expectRefused(result, "reason_required");
  });

  it("refuses a charge for someone who is not a member of the club", async () => {
    const clubId = await newClub();
    const otherClub = await newClub();
    const outsider = await newMember(otherClub);

    const result = await addCharge(clubId, outsider, 1500);

    expectRefused(result, "not_a_member");
  });

  it("refuses a payment of zero sen with invalid_amount", async () => {
    const clubId = await newClub();
    const personId = await newMember(clubId);

    expectRefused(await recordPayment(clubId, personId, 0), "invalid_amount");
  });

  it("stores a payment larger than what is owed exactly, and keeps the rest as credit", async () => {
    const clubId = await newClub();
    const personId = await newMember(clubId);
    await charge(clubId, personId, 1500);

    const paymentId = await pay(clubId, personId, 5000, { method: "qr" });

    const row = must(
      await system
        .from("payments")
        .select("amount_sen, method, direction")
        .eq("id", paymentId)
        .single(),
    );
    expect(row).toEqual({ amount_sen: 5000, method: "qr", direction: "in" });
    expect(await balance(clubId, personId)).toEqual({
      owedSen: 0,
      creditSen: 3500,
    });
  });

  it("stores received_at as given, and uses the database clock when left out", async () => {
    const clubId = await newClub();
    const personId = await newMember(clubId);
    const given = "2026-01-02T03:04:05+00:00";
    const before = Date.now();

    const givenId = await pay(clubId, personId, 100, { receivedAt: given });
    const clockId = await pay(clubId, personId, 100);

    const rows = must(
      await system
        .from("payments")
        .select("id, received_at")
        .in("id", [givenId, clockId]),
    );
    const byId = new Map(rows.map((row) => [row.id, row.received_at]));
    expect(new Date(byId.get(givenId)!).toISOString()).toBe(
      new Date(given).toISOString(),
    );
    // Allow for a small clock gap between this machine and the database.
    expect(new Date(byId.get(clockId)!).getTime()).toBeGreaterThan(
      before - 60_000,
    );
  });

  it("refuses cash without the person who took it, and stores them when given", async () => {
    const clubId = await newClub();
    const personId = await newMember(clubId);
    const admin = await newMember(clubId);

    const without = await recordPayment(clubId, personId, 1000, {
      method: "cash",
    });
    const paymentId = await pay(clubId, personId, 1000, {
      method: "cash",
      receivedByPersonId: admin,
    });

    expectRefused(without, "invalid_input");
    const row = must(
      await system
        .from("payments")
        .select("received_by_person_id")
        .eq("id", paymentId)
        .single(),
    );
    expect(row.received_by_person_id).toBe(admin);
  });
});

describe("which charges a payment covers (AC-6, AC-7)", () => {
  it("covers a friend's named charge first, then the sender's oldest charges, then keeps credit", async () => {
    const clubId = await newClub();
    const sender = await newMember(clubId);
    const friend = await newMember(clubId);
    const friendCharge = await charge(clubId, friend, 1500);
    const older = await charge(clubId, sender, 1000);
    const newer = await charge(clubId, sender, 2000);

    const paymentId = await pay(clubId, sender, 5000, {
      chargeIds: [friendCharge.chargeId],
    });

    expect(await allocationsOn(friendCharge.chargeId)).toEqual([
      expect.objectContaining({
        payment_id: paymentId,
        amount_sen: 1500,
        source: "named",
      }),
    ]);
    expect(await allocationsOn(older.chargeId)).toEqual([
      expect.objectContaining({ amount_sen: 1000, source: "auto" }),
    ]);
    expect(await allocationsOn(newer.chargeId)).toEqual([
      expect.objectContaining({ amount_sen: 2000, source: "auto" }),
    ]);
    expect(await balance(clubId, sender)).toEqual({
      owedSen: 0,
      creditSen: 500,
    });
    expect(await balance(clubId, friend)).toEqual({ owedSen: 0, creditSen: 0 });
    await expectNeverBothOwedAndCredit(clubId, [sender, friend]);
  });

  it("covers named charges in the order given when the payment is too small for both", async () => {
    const clubId = await newClub();
    const sender = await newMember(clubId);
    const first = await charge(clubId, sender, 1000);
    const second = await charge(clubId, sender, 1000);

    await pay(clubId, sender, 1000, {
      chargeIds: [second.chargeId, first.chargeId],
    });

    expect(await openSen(second.chargeId)).toBe(0);
    expect(await openSen(first.chargeId)).toBe(1000);
  });

  it("covers the sender's own open charges oldest first when nothing is named", async () => {
    const clubId = await newClub();
    const sender = await newMember(clubId);
    const older = await charge(clubId, sender, 1000);
    const newer = await charge(clubId, sender, 1000);

    await pay(clubId, sender, 1500);

    expect(await openSen(older.chargeId)).toBe(0);
    expect(await openSen(newer.chargeId)).toBe(500);
    await expectNeverBothOwedAndCredit(clubId, [sender]);
  });

  it("refuses a named charge from another club with charge_not_found", async () => {
    const clubId = await newClub();
    const otherClub = await newClub();
    const sender = await newMember(clubId);
    const elsewhere = await charge(otherClub, await newMember(otherClub), 1000);

    const result = await recordPayment(clubId, sender, 1000, {
      chargeIds: [elsewhere.chargeId],
    });

    expectRefused(result, "charge_not_found");
  });

  it("uses existing credit on a new charge at once (AC-7)", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    await pay(clubId, payer, 2000);

    const { openSen: open } = await charge(clubId, payer, 1500);

    expect(open).toBe(0);
    expect(await balance(clubId, payer)).toEqual({
      owedSen: 0,
      creditSen: 500,
    });
  });
});

describe("allocation limits (AC-10)", () => {
  it("never covers more than a charge when two payments arrive at the same moment", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const { chargeId } = await charge(clubId, payer, 1500);

    await Promise.all([
      pay(clubId, payer, 1500, { chargeIds: [chargeId] }),
      pay(clubId, payer, 1500, { chargeIds: [chargeId] }),
    ]);

    const total = (await allocationsOn(chargeId)).reduce(
      (sum, row) => sum + row.amount_sen,
      0,
    );
    expect(total).toBe(1500);
    expect(await balance(clubId, payer)).toEqual({
      owedSen: 0,
      creditSen: 1500,
    });
  });

  it("refuses a direct allocation larger than the charge", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const paymentId = await pay(clubId, payer, 5000);
    const otherPayer = await newMember(clubId);
    const { chargeId } = await charge(clubId, otherPayer, 1000);

    const result = await system.from("allocations").insert({
      club_id: clubId,
      payment_id: paymentId,
      charge_id: chargeId,
      amount_sen: 1001,
      source: "named",
      actor_kind: "system",
    });

    expectRefused(result, "over_allocated");
  });

  it("refuses a direct allocation larger than the payment's unused money", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    await charge(clubId, payer, 1000);
    const usedUp = await pay(clubId, payer, 1000);
    const otherPayer = await newMember(clubId);
    const { chargeId } = await charge(clubId, otherPayer, 1000);

    const result = await system.from("allocations").insert({
      club_id: clubId,
      payment_id: usedUp,
      charge_id: chargeId,
      amount_sen: 1,
      source: "named",
      actor_kind: "system",
    });

    expectRefused(result, "over_allocated");
  });

  it("refuses a direct allocation that names another club", async () => {
    const clubId = await newClub();
    const otherClub = await newClub();
    const payer = await newMember(clubId);
    const paymentId = await pay(clubId, payer, 5000);
    const otherPayer = await newMember(clubId);
    const { chargeId } = await charge(clubId, otherPayer, 1000);

    const result = await system.from("allocations").insert({
      club_id: otherClub,
      payment_id: paymentId,
      charge_id: chargeId,
      amount_sen: 500,
      source: "named",
      actor_kind: "system",
    });

    expectRefused(result, "over_allocated");
  });

  it("gives every allocation the club of its charge and payment", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const { chargeId } = await charge(clubId, payer, 1000);

    await pay(clubId, payer, 1000);

    const [allocation] = await allocationsOn(chargeId);
    expect(allocation.club_id).toBe(clubId);
  });

  it("refuses a direct draw larger than the source payment's unused money", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const source = await pay(clubId, payer, 2000);
    const refund = await pay(clubId, payer, 500, { direction: "out" });

    const result = await system.from("payment_draws").insert({
      club_id: clubId,
      out_payment_id: refund,
      source_payment_id: source,
      amount_sen: 1600,
      actor_kind: "system",
    });

    expectRefused(result, "over_allocated");
  });
});

describe("responsible person and merges (AC-5, AC-12)", () => {
  it("lands a charge on the responsible person, and on the person once the link is cleared", async () => {
    const clubId = await newClub();
    const host = await newMember(clubId);
    const guest = await newMember(clubId, {
      kind: "guest",
      responsiblePersonId: host,
    });
    const first = await charge(clubId, guest, 1500);

    must(
      await system
        .from("people")
        .update({ responsible_person_id: null })
        .eq("id", guest),
    );
    const second = await charge(clubId, guest, 1000);

    const rows = must(
      await system
        .from("charges")
        .select("id, payer_person_id")
        .in("id", [first.chargeId, second.chargeId]),
    );
    const payerOf = new Map(rows.map((row) => [row.id, row.payer_person_id]));
    expect(payerOf.get(first.chargeId)).toBe(host);
    expect(payerOf.get(second.chargeId)).toBe(guest);
    expect(await balance(clubId, host)).toEqual({
      owedSen: 1500,
      creditSen: 0,
    });
    expect(await balance(clubId, guest)).toEqual({
      owedSen: 1000,
      creditSen: 0,
    });
  });

  it("counts a merged person's charges on the winner, from either id", async () => {
    const clubId = await newClub();
    const winner = await newMember(clubId);
    const loser = await newMember(clubId);
    await charge(clubId, loser, 1500);

    must(
      await system
        .from("people")
        .update({ merged_into_id: winner })
        .eq("id", loser),
    );

    const fromWinner = await balance(clubId, winner);
    const fromLoser = await balance(clubId, loser);
    expect(fromWinner).toEqual({ owedSen: 1500, creditSen: 0 });
    expect(fromLoser).toEqual(fromWinner);
  });

  it("stores a new charge named for a merged person on the winner", async () => {
    const clubId = await newClub();
    const winner = await newMember(clubId);
    const loser = await newMember(clubId);
    must(
      await system
        .from("people")
        .update({ merged_into_id: winner })
        .eq("id", loser),
    );

    const { chargeId } = await charge(clubId, loser, 700);

    const row = must(
      await system
        .from("charges")
        .select("person_id, payer_person_id")
        .eq("id", chargeId)
        .single(),
    );
    expect(row).toEqual({ person_id: winner, payer_person_id: winner });
  });

  it("does not count a person who only has the winner as responsible person in their own balance", async () => {
    const clubId = await newClub();
    const host = await newMember(clubId);
    const guest = await newMember(clubId, {
      kind: "guest",
      responsiblePersonId: host,
    });
    await charge(clubId, guest, 1500);

    expect(await balance(clubId, guest)).toEqual({ owedSen: 0, creditSen: 0 });
    expect(await balance(clubId, host)).toEqual({
      owedSen: 1500,
      creditSen: 0,
    });
  });
});

describe("safe to repeat (AC-15)", () => {
  it("writes one payment and returns the same result when a request id is sent twice in a row", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const requestId = rid();

    const first = must(await recordPayment(clubId, payer, 1000, { requestId }));
    const second = must(
      await recordPayment(clubId, payer, 1000, { requestId }),
    );

    expect(second).toEqual(first);
    const payments = must(
      await system.from("payments").select("id").eq("club_id", clubId),
    );
    expect(payments).toHaveLength(1);
    const logged = must(
      await system
        .from("request_log")
        .select("result")
        .eq("request_id", requestId)
        .single(),
    );
    expect(logged.result).toEqual(first);
  });

  it("writes one payment when a request id is sent twice at the same moment", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const requestId = rid();

    const [first, second] = await Promise.all([
      recordPayment(clubId, payer, 1000, { requestId }),
      recordPayment(clubId, payer, 1000, { requestId }),
    ]);

    expect(must(second)).toEqual(must(first));
    const payments = must(
      await system.from("payments").select("id").eq("club_id", clubId),
    );
    expect(payments).toHaveLength(1);
  });

  it("refuses a request id reused for a different action", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const requestId = rid();
    must(await addCharge(clubId, payer, 1000, { requestId }));

    const reused = await recordPayment(clubId, payer, 1000, { requestId });

    expectRefused(reused, "request_id_reused");
  });
});
