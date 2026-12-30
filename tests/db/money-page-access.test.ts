import { describe, expect, it } from "vitest";
import { newPerson, newSignedInPerson } from "./accounts";
import { systemClient } from "./clients";
import { expectRefused, must, newClub } from "./fixtures";

// Spec 0011, AC-22 and AC-23: a helper with only the cash power refunds cash
// on a player's money page, so api.person_money must let them read it. The
// pay screen keeps asking for payments (app.money_subject), so the read also
// says the cash only helper can not refund by transfer. Each test makes its
// own club.

const system = systemClient();

/** A signed in helper holding these powers live, granted by the owner. */
async function helperWith(
  clubId: string,
  ownerPersonId: string,
  powers: readonly string[],
) {
  const helper = await newSignedInPerson(clubId, { role: "helper" });
  for (const power of powers) {
    must(
      await system.from("helper_powers").insert({
        club_id: clubId,
        member_id: helper.memberId,
        power,
        granted_by_person_id: ownerPersonId,
      }),
    );
  }
  return helper;
}

async function club() {
  const clubId = await newClub();
  const owner = await newPerson(clubId, { role: "owner", signedIn: false });
  const player = await newPerson(clubId, { signedIn: false });
  return { clubId, owner, player };
}

describe("api.person_money: who sees a player's money page (AC-22)", () => {
  it("lets a helper with only cash read it, with cash refunds and no transfer", async () => {
    const { clubId, owner, player } = await club();
    const helper = await helperWith(clubId, owner.personId, ["cash"]);
    const money = must(
      await helper.client
        .schema("api")
        .rpc("person_money", { person_id: player.personId }),
    ) as Record<string, unknown>;
    expect(money.person_id).toBe(player.personId);
    expect(money.is_self).toBe(false);
    expect(money.can_record_cash).toBe(true);
    expect(money.can_refund_transfer).toBe(false);
  });

  it("still lets a helper with payments read it", async () => {
    const { clubId, owner, player } = await club();
    const helper = await helperWith(clubId, owner.personId, ["payments"]);
    const money = must(
      await helper.client
        .schema("api")
        .rpc("person_money", { person_id: player.personId }),
    ) as Record<string, unknown>;
    expect(money.can_refund_transfer).toBe(true);
    expect(money.can_record_cash).toBe(false);
  });

  it("refuses a helper with neither money power, and a player", async () => {
    const { clubId, owner, player } = await club();
    const helper = await helperWith(clubId, owner.personId, ["games"]);
    expectRefused(
      await helper.client
        .schema("api")
        .rpc("person_money", { person_id: player.personId }),
      "not_allowed",
    );
    const other = await newSignedInPerson(clubId);
    expectRefused(
      await other.client
        .schema("api")
        .rpc("person_money", { person_id: player.personId }),
      "not_allowed",
    );
  });

  it("refuses a cash helper of another club", async () => {
    const { player } = await club();
    const elsewhere = await club();
    const helper = await helperWith(
      elsewhere.clubId,
      elsewhere.owner.personId,
      ["cash"],
    );
    expectRefused(
      await helper.client
        .schema("api")
        .rpc("person_money", { person_id: player.personId }),
      "not_allowed",
    );
  });

  it("keeps the pay screen for payments: a cash only helper can not send a receipt for the player", async () => {
    const { clubId, owner, player } = await club();
    const helper = await helperWith(clubId, owner.personId, ["cash"]);
    expectRefused(
      await helper.client
        .schema("api")
        .rpc("pay_screen", { person_id: player.personId }),
      "not_allowed",
    );
  });
});
