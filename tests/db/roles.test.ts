import { afterAll, describe, expect, it } from "vitest";
import {
  forgetSeedClubMembers,
  newPerson,
  newSignIn,
  newSignedInPerson,
  signIn,
  uniqueName,
  type Client,
} from "./accounts";
import { systemClient } from "./clients";
import { expectRefused, must, newClub, randomPhone, rid } from "./fixtures";

// Spec 0004 through the api wrappers: AC-10 (the owner moves a lost phone),
// AC-11 (the owner is set only with the secret key), AC-12 (roles), AC-13
// (helper powers), AC-18 (lists show the last 4 digits) and AC-19 (one
// request id, one result; the tables stay closed to the browser). Each test
// makes its own club, with an owner who is signed in.

const system = systemClient();
const madeInSeedClub: string[] = [];

afterAll(async () => {
  await forgetSeedClubMembers(madeInSeedClub);
});

async function clubWithOwner() {
  const clubId = await newClub();
  const owner = await newSignedInPerson(clubId, { role: "owner" });
  return { clubId, owner };
}

function setRole(
  client: Client,
  memberId: string,
  role: string,
  requestId: string = rid(),
) {
  return client
    .schema("api")
    .rpc("set_role", { request_id: requestId, member_id: memberId, role });
}

function setPowers(
  client: Client,
  memberId: string,
  powers: readonly string[],
  requestId: string = rid(),
) {
  return client.schema("api").rpc("set_helper_powers", {
    request_id: requestId,
    member_id: memberId,
    powers: [...powers],
  });
}

async function livePowers(memberId: string): Promise<string[]> {
  const rows = must(
    await system
      .from("helper_powers")
      .select("power")
      .eq("member_id", memberId)
      .is("revoked_at", null),
  );
  return rows.map((row) => row.power).sort();
}

async function roleOf(memberId: string): Promise<string> {
  return must(
    await system
      .from("club_members")
      .select("role")
      .eq("id", memberId)
      .single(),
  ).role;
}

describe("api.set_role (AC-12)", () => {
  it("makes an active account a helper and records who did it", async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);

    const result = must(await setRole(owner.client, player.memberId, "helper"));

    expect(result).toEqual({
      member_id: player.memberId,
      role: "helper",
      changed: true,
      activity_id: expect.any(String),
    });
    expect(await roleOf(player.memberId)).toBe("helper");
    const changes = must(
      await system
        .from("role_changes")
        .select("old_role, new_role, actor_kind, actor_person_id, club_id")
        .eq("member_id", player.memberId),
    );
    expect(changes).toEqual([
      {
        old_role: "player",
        new_role: "helper",
        actor_kind: "person",
        actor_person_id: owner.personId,
        club_id: clubId,
      },
    ]);
  });

  it("gives one role change and the same result for a repeated request id (AC-19)", async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);
    const requestId = rid();

    const first = must(
      await setRole(owner.client, player.memberId, "helper", requestId),
    );
    const second = must(
      await setRole(owner.client, player.memberId, "helper", requestId),
    );

    expect(second).toEqual(first);
    const changes = must(
      await system
        .from("role_changes")
        .select("id")
        .eq("member_id", player.memberId),
    );
    expect(changes).toHaveLength(1);
  });

  it("changes nothing when the member already has the role", async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);

    const result = must(await setRole(owner.client, player.memberId, "player"));

    expect(result).toMatchObject({ changed: false });
  });

  it("takes every power away when a helper goes back to player (AC-13)", async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await newPerson(clubId, { role: "helper" });
    must(await setPowers(owner.client, helper.memberId, ["games", "players"]));

    must(await setRole(owner.client, helper.memberId, "player"));

    expect(await livePowers(helper.memberId)).toEqual([]);
    const revoked = must(
      await system
        .from("helper_powers")
        .select("revoked_by_person_id")
        .eq("member_id", helper.memberId),
    );
    expect(revoked.map((row) => row.revoked_by_person_id)).toEqual([
      owner.personId,
      owner.personId,
    ]);
  });

  it("refuses to change the owner's role", async () => {
    const { owner } = await clubWithOwner();

    expectRefused(
      await setRole(owner.client, owner.memberId, "player"),
      "owner_role_fixed",
    );
  });

  it.each(["guest", "walk_up", "managed"] as const)(
    "refuses to make a %s a helper",
    async (kind) => {
      const { clubId, owner } = await clubWithOwner();
      const member = await newPerson(clubId, { kind, signedIn: false });

      expectRefused(
        await setRole(owner.client, member.memberId, "helper"),
        "not_allowed",
      );
    },
  );

  it("refuses to make a blocked account a helper", async () => {
    const { clubId, owner } = await clubWithOwner();
    const blocked = await newPerson(clubId, { status: "blocked" });

    expectRefused(
      await setRole(owner.client, blocked.memberId, "helper"),
      "not_allowed",
    );
  });

  it("refuses the owner role and unknown roles", async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);

    for (const role of ["owner", "admin"]) {
      expectRefused(
        await setRole(owner.client, player.memberId, role),
        "invalid_input",
      );
    }
  });

  it("refuses a player, and a helper with every power", async () => {
    const { clubId, owner } = await clubWithOwner();
    const target = await newPerson(clubId);
    const player = await newSignedInPerson(clubId);
    const helper = await newSignedInPerson(clubId, { role: "helper" });
    must(
      await setPowers(owner.client, helper.memberId, [
        "bookings",
        "games",
        "payments",
        "cash",
        "players",
        "team",
      ]),
    );

    expectRefused(
      await setRole(player.client, target.memberId, "helper"),
      "not_allowed",
    );
    expectRefused(
      await setRole(helper.client, target.memberId, "helper"),
      "not_allowed",
    );
  });

  it("refuses the owner of another club", async () => {
    const { clubId } = await clubWithOwner();
    const target = await newPerson(clubId);
    const other = await clubWithOwner();

    expectRefused(
      await setRole(other.owner.client, target.memberId, "helper"),
      "not_allowed",
    );
  });

  it("refuses a member that does not exist", async () => {
    const { owner } = await clubWithOwner();

    expectRefused(
      await setRole(owner.client, crypto.randomUUID(), "helper"),
      "member_not_found",
    );
  });
});

describe("api.set_helper_powers (AC-13)", () => {
  it("sets exactly the powers given, revoking the rest", async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await newPerson(clubId, { role: "helper" });
    must(await setPowers(owner.client, helper.memberId, ["games", "cash"]));

    const result = must(
      await setPowers(owner.client, helper.memberId, ["games", "players"]),
    );

    expect(result).toEqual({
      member_id: helper.memberId,
      powers: ["games", "players"],
      activity_id: expect.any(String),
    });
    expect(await livePowers(helper.memberId)).toEqual(["games", "players"]);
    const granted = must(
      await system
        .from("helper_powers")
        .select("granted_by_person_id")
        .eq("member_id", helper.memberId),
    );
    expect(
      granted.every((row) => row.granted_by_person_id === owner.personId),
    ).toBe(true);
  });

  it("keeps one live row per power when a power is given twice", async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await newPerson(clubId, { role: "helper" });

    must(await setPowers(owner.client, helper.memberId, ["games", "games"]));
    must(await setPowers(owner.client, helper.memberId, ["games"]));

    expect(await livePowers(helper.memberId)).toEqual(["games"]);
  });

  it("clears every power with an empty list", async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await newPerson(clubId, { role: "helper" });
    must(await setPowers(owner.client, helper.memberId, ["team"]));

    must(await setPowers(owner.client, helper.memberId, []));

    expect(await livePowers(helper.memberId)).toEqual([]);
  });

  it("refuses powers for a player", async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);

    expectRefused(
      await setPowers(owner.client, player.memberId, ["games"]),
      "not_a_helper",
    );
  });

  it("refuses an unknown power", async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await newPerson(clubId, { role: "helper" });

    expectRefused(
      await setPowers(owner.client, helper.memberId, ["admin"]),
      "invalid_input",
    );
  });

  it("refuses a helper giving themself more powers", async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await newSignedInPerson(clubId, { role: "helper" });
    must(await setPowers(owner.client, helper.memberId, ["players"]));

    expectRefused(
      await setPowers(helper.client, helper.memberId, ["players", "cash"]),
      "not_allowed",
    );
  });
});

describe("closed tables (AC-19)", () => {
  it.each(["helper_powers", "role_changes", "person_merges"] as const)(
    "keeps %s away from a signed in person",
    async (table) => {
      const { owner } = await clubWithOwner();

      const result = await owner.client.from(table).select("*");

      expect(result.error?.message).toMatch(/permission denied/);
    },
  );
});

describe("api.move_phone (AC-10)", () => {
  function movePhone(client: Client, personId: string, phone: string) {
    return client
      .schema("api")
      .rpc("move_phone", { request_id: rid(), person_id: personId, phone });
  }

  it("moves a player to a new number and ends every session on the old one", async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newSignedInPerson(clubId);
    const next = randomPhone();

    const result = must(await movePhone(owner.client, player.personId, next));

    expect(result).toEqual({
      person_id: player.personId,
      old_last4: player.phone?.slice(-4),
      new_last4: next.slice(-4),
      activity_id: expect.any(String),
    });
    const person = must(
      await system
        .from("people")
        .select("phone, auth_user_id")
        .eq("id", player.personId)
        .single(),
    );
    expect(person).toEqual({ phone: next, auth_user_id: null });
    const oldSignIn = await system.auth.admin.getUserById(
      player.authUserId ?? "",
    );
    expect(oldSignIn.data.user).toBeNull();
    expectRefused(
      await player.client.schema("api").rpc("complete_sign_up", {
        request_id: rid(),
        display_name: uniqueName("Lost"),
      }),
      "not_signed_in",
    );
  });

  it("lets the player sign in with the new number and get their record back (AC-8)", async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newSignedInPerson(clubId);
    const next = randomPhone();
    must(await movePhone(owner.client, player.personId, next));
    await newSignIn(next);
    const client = await signIn(next);

    const result = must(
      await client.schema("api").rpc("complete_sign_up", {
        request_id: rid(),
        display_name: uniqueName("Back"),
      }),
    );
    madeInSeedClub.push(player.personId);

    expect(result).toMatchObject({ person_id: player.personId, claimed: true });
  });

  it("refuses a number another person holds", async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);
    const other = await newPerson(clubId, { signedIn: false });

    expectRefused(
      await movePhone(owner.client, player.personId, other.phone ?? ""),
      "phone_in_use",
    );
  });

  it("refuses to move the owner's own phone", async () => {
    const { owner } = await clubWithOwner();

    expectRefused(
      await movePhone(owner.client, owner.personId, randomPhone()),
      "not_allowed",
    );
  });

  it("refuses a person outside the owner's club", async () => {
    const { owner } = await clubWithOwner();
    const stranger = await newPerson(await newClub());

    expectRefused(
      await movePhone(owner.client, stranger.personId, randomPhone()),
      "person_not_found",
    );
  });

  it("refuses a number that is not E.164", async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);

    expectRefused(
      await movePhone(owner.client, player.personId, "0123456789"),
      "invalid_input",
    );
  });

  it("refuses a helper, even one with the players power", async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);
    const helper = await newSignedInPerson(clubId, { role: "helper" });
    must(await setPowers(owner.client, helper.memberId, ["players"]));

    expectRefused(
      await movePhone(helper.client, player.personId, randomPhone()),
      "not_allowed",
    );
  });
});

describe("api.system_set_owner (AC-11)", () => {
  function setOwner(clubId: string, phone: string, displayName: string) {
    return system.schema("api").rpc("system_set_owner", {
      request_id: rid(),
      club_id: clubId,
      phone,
      display_name: displayName,
    });
  }

  it("makes a pending owner record for a new phone, which sign up then claims", async () => {
    const clubId = await newClub();
    const phone = randomPhone();
    const name = uniqueName("Boss");

    const result = must(await setOwner(clubId, phone, name)) as {
      status: string;
      person_id: string;
      member_id: string;
    };

    expect(result.status).toBe("owner_set");
    const member = must(
      await system
        .from("club_members")
        .select("role, member_kind, status, display_name")
        .eq("id", result.member_id)
        .single(),
    );
    expect(member).toEqual({
      role: "owner",
      member_kind: "account",
      status: "active",
      display_name: name,
    });
    const change = must(
      await system
        .from("role_changes")
        .select("old_role, new_role, actor_kind, actor_person_id")
        .eq("member_id", result.member_id)
        .single(),
    );
    expect(change).toEqual({
      old_role: "player",
      new_role: "owner",
      actor_kind: "system",
      actor_person_id: null,
    });

    await newSignIn(phone);
    const client = await signIn(phone);
    const claimed = must(
      await client.schema("api").rpc("complete_sign_up", {
        request_id: rid(),
        display_name: uniqueName("Boss"),
      }),
    );
    madeInSeedClub.push(result.person_id);
    expect(claimed).toMatchObject({
      person_id: result.person_id,
      claimed: true,
    });
  });

  it("says no change for the owner's own phone", async () => {
    const clubId = await newClub();
    const phone = randomPhone();
    must(await setOwner(clubId, phone, uniqueName("Boss")));

    const again = must(await setOwner(clubId, phone, uniqueName("Boss")));

    expect(again).toMatchObject({ status: "no_change" });
  });

  it("moves the owner's account to a new phone and ends the old sign in", async () => {
    const { clubId, owner } = await clubWithOwner();
    const next = randomPhone();

    const result = must(await setOwner(clubId, next, owner.displayName));

    expect(result).toMatchObject({
      status: "owner_moved",
      new_last4: next.slice(-4),
    });
    const oldSignIn = await system.auth.admin.getUserById(
      owner.authUserId ?? "",
    );
    expect(oldSignIn.data.user).toBeNull();
  });

  it("refuses a guest's phone", async () => {
    const clubId = await newClub();
    const guest = await newPerson(clubId, { kind: "guest", signedIn: false });

    expectRefused(
      await setOwner(clubId, guest.phone ?? "", uniqueName("Boss")),
      "invalid_input",
    );
  });

  it("refuses a blocked member, who could not act as owner", async () => {
    const clubId = await newClub();
    const blocked = await newPerson(clubId, {
      status: "blocked",
      signedIn: false,
    });

    expectRefused(
      await setOwner(clubId, blocked.phone ?? "", uniqueName("Boss")),
      "invalid_input",
    );
    expect(await roleOf(blocked.memberId)).toBe("player");
  });

  it("refuses a phone that is not E.164 and a club that does not exist", async () => {
    expectRefused(
      await setOwner(await newClub(), "60123456789", uniqueName("Boss")),
      "invalid_input",
    );
    expectRefused(
      await setOwner(crypto.randomUUID(), randomPhone(), uniqueName("Boss")),
      "club_not_found",
    );
  });

  it("is not open to a signed in person, even the owner", async () => {
    const { clubId, owner } = await clubWithOwner();

    const result = await owner.client.schema("api").rpc("system_set_owner", {
      request_id: rid(),
      club_id: clubId,
      phone: randomPhone(),
      display_name: uniqueName("Coup"),
    });

    expect(result.error).not.toBeNull();
    expect(await roleOf(owner.memberId)).toBe("owner");
  });
});

describe("api.system_list_players (AC-18)", () => {
  function list(
    clubId: string,
    options: {
      readonly search?: string;
      readonly afterKey?: string;
      readonly afterMemberId?: string;
      readonly exceptMemberId?: string;
      readonly maxRows?: number;
    } = {},
  ) {
    return system.schema("api").rpc("system_list_players", {
      club_id: clubId,
      search: options.search,
      after_key: options.afterKey,
      after_member_id: options.afterMemberId,
      except_member_id: options.exceptMemberId,
      max_rows: options.maxRows,
    });
  }

  it("shows display names and only the last 4 digits", async () => {
    const clubId = await newClub();
    const player = await newPerson(clubId, { displayName: "Ali Test" });

    const rows = must(await list(clubId));

    expect(rows).toEqual([
      expect.objectContaining({
        member_id: player.memberId,
        display_name: "Ali Test",
        last4: player.phone?.slice(-4),
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain(player.phone ?? "");
  });

  it("finds a player by the end of their phone and by part of their name", async () => {
    const clubId = await newClub();
    const player = await newPerson(clubId, { displayName: "Player One" });
    await newPerson(clubId, { displayName: "Someone Else" });
    const last4 = player.phone?.slice(-4) ?? "";

    const byDigits = must(await list(clubId, { search: last4 }));
    const byName = must(await list(clubId, { search: "pla" }));

    expect(byDigits.map((row) => row.member_id)).toEqual([player.memberId]);
    expect(byName.map((row) => row.member_id)).toEqual([player.memberId]);
  });

  it("treats % and _ in a search as plain text", async () => {
    const clubId = await newClub();
    await newPerson(clubId, { displayName: "Anyone" });

    expect(must(await list(clubId, { search: "%" }))).toEqual([]);
    expect(must(await list(clubId, { search: "_" }))).toEqual([]);
  });

  it("pages by name with a cursor, and leaves out the record being merged into", async () => {
    const clubId = await newClub();
    const names = ["Anna", "Bala", "Chen"];
    const members = [];
    for (const displayName of names) {
      members.push(await newPerson(clubId, { displayName }));
    }

    const first = must(await list(clubId, { maxRows: 2 }));
    const last = first.at(-1);
    const rest = must(
      await list(clubId, {
        afterKey: last?.name_key,
        afterMemberId: last?.member_id,
      }),
    );
    const forMerge = must(
      await list(clubId, { exceptMemberId: members[0]?.memberId }),
    );

    expect(first.map((row) => row.display_name)).toEqual(["Anna", "Bala"]);
    expect(rest.map((row) => row.display_name)).toEqual(["Chen"]);
    expect(forMerge.map((row) => row.display_name)).toEqual(["Bala", "Chen"]);
  });

  it("is not open to a signed in person", async () => {
    const { clubId, owner } = await clubWithOwner();

    const result = await owner.client
      .schema("api")
      .rpc("system_list_players", { club_id: clubId });

    expect(result.error).not.toBeNull();
  });
});
