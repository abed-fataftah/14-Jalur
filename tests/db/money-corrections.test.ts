import { describe, expect, it } from "vitest";
import { systemClient } from "./clients";
import {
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

// Spec 0002: charge reversals, refunds and payment reversals.
const system = systemClient();

function reverseCharge(chargeId: string, reason = "rained off") {
  return system.schema("api").rpc("system_reverse_charge", {
    request_id: rid(),
    charge_id: chargeId,
    reason,
  });
}

function reversePayment(paymentId: string, reason = "approved by mistake") {
  return system.schema("api").rpc("system_reverse_payment", {
    request_id: rid(),
    payment_id: paymentId,
    reason,
  });
}

describe("reversing a charge (AC-8)", () => {
  it("adds a minus row, releases what was paid and turns it into the sender's credit", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const { chargeId } = await charge(clubId, payer, 1500);
    await pay(clubId, payer, 1500);

    const result = must(await reverseCharge(chargeId)) as {
      reversal_charge_id: string;
      released_sen: number;
    };

    expect(result.released_sen).toBe(1500);
    const reversal = must(
      await system
        .from("charges")
        .select("amount_sen, reverses_charge_id")
        .eq("id", result.reversal_charge_id)
        .single(),
    );
    expect(reversal).toEqual({
      amount_sen: -1500,
      reverses_charge_id: chargeId,
    });
    expect(await balance(clubId, payer)).toEqual({
      owedSen: 0,
      creditSen: 1500,
    });
    expect(await openSen(chargeId)).toBe(0);
  });

  it("copies every column of the original but the amount sign and the reason", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const { chargeId } = await charge(clubId, payer, 1500, { pot: "team" });
    const columns =
      "club_id, person_id, payer_person_id, pot, kind, amount_sen, booking_id, reason";

    const result = must(await reverseCharge(chargeId, "forgiven")) as {
      reversal_charge_id: string;
    };

    const original = must(
      await system.from("charges").select(columns).eq("id", chargeId).single(),
    );
    const reversal = must(
      await system
        .from("charges")
        .select(columns)
        .eq("id", result.reversal_charge_id)
        .single(),
    );
    expect(reversal).toEqual({
      ...original,
      amount_sen: -original.amount_sen,
      reason: "forgiven",
    });
  });

  it("writes release rows that copy their original allocation's source", async () => {
    const clubId = await newClub();
    const sender = await newMember(clubId);
    const friend = await newMember(clubId);
    const { chargeId } = await charge(clubId, friend, 1500);
    await pay(clubId, sender, 1500, { chargeIds: [chargeId] });

    must(await reverseCharge(chargeId));

    const rows = must(
      await system
        .from("allocations")
        .select("amount_sen, source, reverses_allocation_id")
        .eq("charge_id", chargeId)
        .order("amount_sen"),
    );
    expect(rows).toEqual([
      expect.objectContaining({
        amount_sen: -1500,
        source: "named",
        reverses_allocation_id: expect.any(String),
      }),
      expect.objectContaining({ amount_sen: 1500, source: "named" }),
    ]);
    // The released money is the sender's credit, not the friend's.
    expect(await balance(clubId, sender)).toEqual({
      owedSen: 0,
      creditSen: 1500,
    });
  });

  it("refuses a second reversal of the same charge", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const { chargeId } = await charge(clubId, payer, 1500);
    must(await reverseCharge(chargeId));

    expectRefused(await reverseCharge(chargeId), "charge_already_reversed");
  });

  it("refuses to reverse a reversal row", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const { chargeId } = await charge(clubId, payer, 1500);
    const result = must(await reverseCharge(chargeId)) as {
      reversal_charge_id: string;
    };

    expectRefused(
      await reverseCharge(result.reversal_charge_id),
      "charge_not_found",
    );
  });

  it("refuses a reversal without a reason", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const { chargeId } = await charge(clubId, payer, 1500);

    expectRefused(await reverseCharge(chargeId, " "), "reason_required");
  });
});

describe("refunds (AC-9)", () => {
  it("pays credit back out, so a later charge stays open", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    await pay(clubId, payer, 5000);

    await pay(clubId, payer, 5000, { direction: "out" });
    const { openSen: open } = await charge(clubId, payer, 1500);

    expect(open).toBe(1500);
    expect(await balance(clubId, payer)).toEqual({
      owedSen: 1500,
      creditSen: 0,
    });
  });

  it("refuses a refund larger than the payer's credit", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    await pay(clubId, payer, 1000);

    const result = await recordPayment(clubId, payer, 1001, {
      direction: "out",
    });

    expectRefused(result, "not_enough_credit");
  });

  it("draws on the older unused payment first, adding up to exactly the refund", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const newer = await pay(clubId, payer, 3000, {
      receivedAt: "2026-03-01T00:00:00Z",
    });
    const older = await pay(clubId, payer, 1000, {
      receivedAt: "2026-02-01T00:00:00Z",
    });

    const refund = await pay(clubId, payer, 2500, { direction: "out" });

    const draws = must(
      await system
        .from("payment_draws")
        .select("source_payment_id, amount_sen")
        .eq("out_payment_id", refund),
    );
    expect(draws).toEqual(
      expect.arrayContaining([
        { source_payment_id: older, amount_sen: 1000 },
        { source_payment_id: newer, amount_sen: 1500 },
      ]),
    );
    expect(draws).toHaveLength(2);
  });

  it("refuses a refund by grant, and a refund that names charges", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    await pay(clubId, payer, 5000);
    const { chargeId } = await charge(clubId, payer, 100);

    const byGrant = await recordPayment(clubId, payer, 100, {
      direction: "out",
      method: "grant",
      note: "test",
    });
    const withCharges = await recordPayment(clubId, payer, 100, {
      direction: "out",
      chargeIds: [chargeId],
    });

    expectRefused(byGrant, "invalid_input");
    expectRefused(withCharges, "invalid_input");
  });

  it("refuses a grant with no note", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);

    const result = await recordPayment(clubId, payer, 1000, {
      method: "grant",
    });

    expectRefused(result, "reason_required");
  });
});

describe("reversing a payment (AC-9, AC-7)", () => {
  it("refuses to reverse a payment that was partly refunded, until the refund is reversed", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const first = await pay(clubId, payer, 3000, {
      receivedAt: "2026-02-01T00:00:00Z",
    });
    const { chargeId } = await charge(clubId, payer, 1500);
    await pay(clubId, payer, 2000, { receivedAt: "2026-03-01T00:00:00Z" });
    const refund = await pay(clubId, payer, 1000, { direction: "out" });

    expectRefused(await reversePayment(first), "payment_already_refunded");

    must(await reversePayment(refund, "refund by mistake"));
    must(await reversePayment(first));

    // The charge first paid by `first` reopened, then the other payment's
    // credit covered it again.
    expect(await openSen(chargeId)).toBe(0);
    expect(await balance(clubId, payer)).toEqual({
      owedSen: 0,
      creditSen: 500,
    });
    await expectNeverBothOwedAndCredit(clubId, [payer]);
  });

  it("reopens the charges a reversed payment covered when there is no other credit", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const { chargeId } = await charge(clubId, payer, 1500);
    const paymentId = await pay(clubId, payer, 1500);

    const result = must(await reversePayment(paymentId)) as {
      released_sen: number;
    };

    expect(result.released_sen).toBe(1500);
    expect(await openSen(chargeId)).toBe(1500);
    expect(await balance(clubId, payer)).toEqual({
      owedSen: 1500,
      creditSen: 0,
    });
  });

  it("copies every column of the original but the direction and the note", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const admin = await newMember(clubId);
    const paymentId = await pay(clubId, payer, 1500, {
      method: "cash",
      receivedByPersonId: admin,
      receivedAt: "2026-02-01T00:00:00Z",
    });
    const columns =
      "club_id, payer_person_id, direction, method, amount_sen, received_at, received_by_person_id, note";

    const result = must(await reversePayment(paymentId, "wrong person")) as {
      reversal_payment_id: string;
    };

    const original = must(
      await system
        .from("payments")
        .select(columns)
        .eq("id", paymentId)
        .single(),
    );
    const reversal = must(
      await system
        .from("payments")
        .select(columns)
        .eq("id", result.reversal_payment_id)
        .single(),
    );
    expect(reversal).toEqual({
      ...original,
      direction: "out",
      note: "wrong person",
    });
  });

  it("refuses a second reversal of the same payment", async () => {
    const clubId = await newClub();
    const payer = await newMember(clubId);
    const paymentId = await pay(clubId, payer, 1500);
    must(await reversePayment(paymentId));

    expectRefused(await reversePayment(paymentId), "payment_already_reversed");
  });
});
