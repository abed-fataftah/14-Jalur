import { describe, expect, it } from "vitest";
import { systemClient } from "./clients";
import { charge, must, newClub, newMember, pay, rid } from "./fixtures";

// Spec 0002: money by pot (AC-11).
const system = systemClient();
const LONG_AGO = "2000-01-01T00:00:00Z";
const FAR_AHEAD = "2100-01-01T00:00:00Z";

async function moneyByPot(
  clubId: string,
  fromTime = LONG_AGO,
  toTime = FAR_AHEAD,
) {
  const rows = must(
    await system.schema("api").rpc("system_money_by_pot", {
      club_id: clubId,
      from_time: fromTime,
      to_time: toTime,
    }),
  );
  return Object.fromEntries(rows.map((row) => [row.pot, row]));
}

async function createdAt(table: "charges" | "payments", id: string) {
  const row = must(
    await system.from(table).select("created_at").eq("id", id).single(),
  );
  return row.created_at;
}

describe("money by pot (AC-11)", () => {
  it("reports social and team money apart, with money and grants in their own columns", async () => {
    const clubId = await newClub();
    const player = await newMember(clubId);
    const social = await charge(clubId, player, 1500, { pot: "social" });
    await pay(clubId, player, 1500, { chargeIds: [social.chargeId] });
    const team = await charge(clubId, player, 800, { pot: "team" });
    await pay(clubId, player, 800, {
      method: "grant",
      note: "kit sponsor",
      chargeIds: [team.chargeId],
    });

    const report = await moneyByPot(clubId);

    expect(report.social).toEqual({
      pot: "social",
      charged_sen: 1500,
      settled_money_sen: 1500,
      settled_grant_sen: 0,
      open_sen: 0,
    });
    expect(report.team).toEqual({
      pot: "team",
      charged_sen: 800,
      settled_money_sen: 0,
      settled_grant_sen: 800,
      open_sen: 0,
    });
  });

  it("leaves a reversed charge out of charged_sen and open_sen", async () => {
    const clubId = await newClub();
    const player = await newMember(clubId);
    await charge(clubId, player, 1000);
    const reversed = await charge(clubId, player, 500);
    must(
      await system.schema("api").rpc("system_reverse_charge", {
        request_id: rid(),
        charge_id: reversed.chargeId,
        reason: "rained off",
      }),
    );

    const report = await moneyByPot(clubId);

    expect(report.social.charged_sen).toBe(1000);
    expect(report.social.open_sen).toBe(1000);
  });

  it("returns both pots with zeros for a club with no charges", async () => {
    const clubId = await newClub();

    const report = await moneyByPot(clubId);

    expect(Object.keys(report).sort()).toEqual(["social", "team"]);
    expect(report.team.charged_sen).toBe(0);
  });

  it("includes a charge made exactly at from_time and leaves out one made exactly at to_time", async () => {
    const clubId = await newClub();
    const player = await newMember(clubId);
    const { chargeId } = await charge(clubId, player, 1500);
    const at = await createdAt("charges", chargeId);

    const fromEqual = await moneyByPot(clubId, at, FAR_AHEAD);
    const toEqual = await moneyByPot(clubId, LONG_AGO, at);

    expect(fromEqual.social.charged_sen).toBe(1500);
    expect(toEqual.social.charged_sen).toBe(0);
  });

  it("counts money allocated after to_time on a charge inside the window as settled", async () => {
    const clubId = await newClub();
    const player = await newMember(clubId);
    const { chargeId } = await charge(clubId, player, 1500);
    const paymentId = await pay(clubId, player, 1500);
    // The window ends when the payment arrived, so its allocation is at
    // to_time, outside the window, while the charge is inside it.
    const paidAt = await createdAt("payments", paymentId);
    expect(
      new Date(paidAt) > new Date(await createdAt("charges", chargeId)),
    ).toBe(true);

    const report = await moneyByPot(clubId, LONG_AGO, paidAt);

    expect(report.social.charged_sen).toBe(1500);
    expect(report.social.settled_money_sen).toBe(1500);
    expect(report.social.open_sen).toBe(0);
  });
});
