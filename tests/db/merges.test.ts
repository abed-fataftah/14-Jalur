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
import {
  expectRefused,
  must,
  newClub,
  newGame,
  randomPhone,
  rid,
} from "./fixtures";

// Spec 0004 through the api wrappers: AC-16 (merging two records of one
// person) and AC-17 (the owner undoes a merge, and everything comes back).
// Each test makes its own club, with an owner who is signed in.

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

function merge(
  client: Client,
  keepPersonId: string,
  mergePersonId: string,
  requestId: string = rid(),
) {
  return client.schema("api").rpc("merge_people", {
    request_id: requestId,
    keep_person_id: keepPersonId,
    merge_person_id: mergePersonId,
  });
}

function undo(client: Client, mergeId: string) {
  return client
    .schema("api")
    .rpc("undo_merge", { request_id: rid(), merge_id: mergeId });
}

function mergeIdOf(data: unknown): string {
  return (data as { merge_id: string }).merge_id;
}

/** Everything a merge may change about two people, to compare after an undo. */
async function snapshot(personIds: readonly string[]) {
  const people = must(
    await system
      .from("people")
      .select("id, phone, auth_user_id, merged_into_id, responsible_person_id")
      .in("id", [...personIds])
      .order("id"),
  );
  const members = must(
    await system
      .from("club_members")
      .select("id, member_kind, status, display_name")
      .in("person_id", [...personIds])
      .order("id"),
  );
  const bookings = must(
    await system
      .from("bookings")
      .select("id, person_id, booked_by_person_id")
      .in("person_id", [...personIds])
      .order("id"),
  );
  return { people, members, bookings };
}

async function book(
  clubId: string,
  gameId: string,
  spotId: string,
  personId: string,
): Promise<string> {
  return must(
    await system
      .from("bookings")
      .insert({
        club_id: clubId,
        game_id: gameId,
        spot_id: spotId,
        person_id: personId,
        booked_by_person_id: personId,
      })
      .select("id")
      .single(),
  ).id;
}

async function giveHelper(
  owner: { readonly client: Client },
  clubId: string,
  powers: readonly string[],
) {
  const helper = await newSignedInPerson(clubId, { role: "helper" });
  must(
    await owner.client.schema("api").rpc("set_helper_powers", {
      request_id: rid(),
      member_id: helper.memberId,
      powers: [...powers],
    }),
  );
  return helper;
}

describe("api.merge_people (AC-16)", () => {
  it("makes a walk up record the account of the merged sign in", async () => {
    const { clubId, owner } = await clubWithOwner();
    const walkUp = await newPerson(clubId, {
      kind: "walk_up",
      phone: null,
      displayName: "Faiz Walkup",
    });
    const real = await newSignedInPerson(clubId, { displayName: "Faiz Real" });

    const result = await merge(owner.client, walkUp.personId, real.personId);

    expect(result.error).toBeNull();
    const after = await snapshot([walkUp.personId, real.personId]);
    expect(after.people).toContainEqual(
      expect.objectContaining({
        id: walkUp.personId,
        phone: real.phone,
        auth_user_id: real.authUserId,
        merged_into_id: null,
      }),
    );
    expect(after.people).toContainEqual(
      expect.objectContaining({
        id: real.personId,
        phone: null,
        auth_user_id: null,
        merged_into_id: walkUp.personId,
      }),
    );
    expect(after.members).toContainEqual({
      id: walkUp.memberId,
      member_kind: "account",
      status: "active",
      display_name: "Faiz Walkup",
    });
    expect(after.members).toContainEqual(
      expect.objectContaining({ id: real.memberId, status: "merged" }),
    );
  });

  it("records who merged and returns the same merge for a repeated request id", async () => {
    const { clubId, owner } = await clubWithOwner();
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const lose = await newPerson(clubId, { kind: "walk_up", phone: null });
    const requestId = rid();

    const first = must(
      await merge(owner.client, keep.personId, lose.personId, requestId),
    );
    const second = must(
      await merge(owner.client, keep.personId, lose.personId, requestId),
    );

    expect(second).toEqual(first);
    const row = must(
      await system
        .from("person_merges")
        .select("winner_person_id, loser_person_id, actor_person_id")
        .eq("id", mergeIdOf(first))
        .single(),
    );
    expect(row).toEqual({
      winner_person_id: keep.personId,
      loser_person_id: lose.personId,
      actor_person_id: owner.personId,
    });
  });

  it("moves the merged record's bookings to the kept one", async () => {
    const { clubId, owner } = await clubWithOwner();
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const lose = await newPerson(clubId, { kind: "walk_up", phone: null });
    const { gameId, spotIds } = await newGame(clubId, 2);
    const bookingId = await book(
      clubId,
      gameId,
      spotIds[0] ?? "",
      lose.personId,
    );

    must(await merge(owner.client, keep.personId, lose.personId));

    const booking = must(
      await system
        .from("bookings")
        .select("person_id, booked_by_person_id")
        .eq("id", bookingId)
        .single(),
    );
    expect(booking).toEqual({
      person_id: keep.personId,
      booked_by_person_id: keep.personId,
    });
  });

  it("refuses two records booked in the same game", async () => {
    const { clubId, owner } = await clubWithOwner();
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const lose = await newPerson(clubId, { kind: "walk_up", phone: null });
    const { gameId, spotIds } = await newGame(clubId, 2);
    await book(clubId, gameId, spotIds[0] ?? "", keep.personId);
    await book(clubId, gameId, spotIds[1] ?? "", lose.personId);

    const result = await merge(owner.client, keep.personId, lose.personId);

    expectRefused(result, "merge_booking_clash");
    expect(result.error?.details).toBe(gameId);
  });

  it("refuses two records that each have a sign in", async () => {
    const { clubId, owner } = await clubWithOwner();
    const one = await newPerson(clubId);
    const two = await newPerson(clubId);

    expectRefused(
      await merge(owner.client, one.personId, two.personId),
      "merge_two_accounts",
    );
  });

  it("keeps a block: the kept record becomes blocked when the merged one was", async () => {
    const { clubId, owner } = await clubWithOwner();
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const lose = await newPerson(clubId, {
      kind: "walk_up",
      phone: null,
      status: "blocked",
    });

    must(await merge(owner.client, keep.personId, lose.personId));

    const member = must(
      await system
        .from("club_members")
        .select("status")
        .eq("id", keep.memberId)
        .single(),
    );
    expect(member.status).toBe("blocked");
  });

  it("refuses a record merged into itself, and a helper or owner as the merged one", async () => {
    const { clubId, owner } = await clubWithOwner();
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const helper = await newPerson(clubId, { role: "helper", phone: null });

    expectRefused(
      await merge(owner.client, keep.personId, keep.personId),
      "merge_not_allowed",
    );
    expectRefused(
      await merge(owner.client, keep.personId, helper.personId),
      "merge_not_allowed",
    );
    expectRefused(
      await merge(owner.client, keep.personId, owner.personId),
      "merge_not_allowed",
    );
  });

  it("refuses a record from another club", async () => {
    const { clubId, owner } = await clubWithOwner();
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const stranger = await newPerson(await newClub(), {
      kind: "walk_up",
      phone: null,
    });

    expectRefused(
      await merge(owner.client, keep.personId, stranger.personId),
      "not_a_member",
    );
  });

  it("refuses a record that was already merged away", async () => {
    const { clubId, owner } = await clubWithOwner();
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const lose = await newPerson(clubId, { kind: "walk_up", phone: null });
    must(await merge(owner.client, keep.personId, lose.personId));
    const third = await newPerson(clubId, { kind: "walk_up", phone: null });

    expectRefused(
      await merge(owner.client, third.personId, lose.personId),
      "merge_not_allowed",
    );
  });

  it("lets a helper with Players merge two players' records", async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await giveHelper(owner, clubId, ["players"]);
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const lose = await newPerson(clubId, { kind: "walk_up", phone: null });

    expect(
      (await merge(helper.client, keep.personId, lose.personId)).error,
    ).toBeNull();
  });

  it("refuses a helper without Players, and a player", async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await giveHelper(owner, clubId, ["games"]);
    const player = await newSignedInPerson(clubId);
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const lose = await newPerson(clubId, { kind: "walk_up", phone: null });

    expectRefused(
      await merge(helper.client, keep.personId, lose.personId),
      "not_allowed",
    );
    expectRefused(
      await merge(player.client, keep.personId, lose.personId),
      "not_allowed",
    );
  });

  it("refuses a helper merging their own guest's record", async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await giveHelper(owner, clubId, ["players"]);
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const guest = await newPerson(clubId, {
      kind: "guest",
      phone: null,
      responsiblePersonId: helper.personId,
    });

    expectRefused(
      await merge(helper.client, keep.personId, guest.personId),
      "not_allowed",
    );
  });

  it("refuses a blocked helper even with Players", async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await giveHelper(owner, clubId, ["players"]);
    must(
      await system
        .from("club_members")
        .update({ status: "blocked" })
        .eq("id", helper.memberId),
    );
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const lose = await newPerson(clubId, { kind: "walk_up", phone: null });

    expectRefused(
      await merge(helper.client, keep.personId, lose.personId),
      "not_allowed",
    );
  });

  it("refuses merging a person into their own guest with a named error", async () => {
    const { clubId, owner } = await clubWithOwner();
    const host = await newPerson(clubId, { kind: "walk_up", signedIn: false });
    const guest = await newPerson(clubId, {
      kind: "guest",
      phone: null,
      responsiblePersonId: host.personId,
    });

    expectRefused(
      await merge(owner.client, guest.personId, host.personId),
      "merge_not_allowed",
    );
  });

  it("lets a helper merge again once unblocked, since the Players power was kept (AC-13)", async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await giveHelper(owner, clubId, ["players"]);
    const setStatus = (status: "active" | "blocked") =>
      system.from("club_members").update({ status }).eq("id", helper.memberId);
    must(await setStatus("blocked"));
    must(await setStatus("active"));
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const lose = await newPerson(clubId, { kind: "walk_up", phone: null });

    must(await merge(helper.client, keep.personId, lose.personId));
  });
});

describe("api.undo_merge (AC-17)", () => {
  it("brings both records back exactly as they were", async () => {
    const { clubId, owner } = await clubWithOwner();
    const walkUp = await newPerson(clubId, {
      kind: "walk_up",
      phone: null,
      displayName: "Faiz Walkup",
    });
    const real = await newSignedInPerson(clubId, { displayName: "Faiz Real" });
    const { gameId, spotIds } = await newGame(clubId, 2);
    await book(clubId, gameId, spotIds[0] ?? "", real.personId);
    const before = await snapshot([walkUp.personId, real.personId]);
    const mergeId = mergeIdOf(
      must(await merge(owner.client, walkUp.personId, real.personId)),
    );

    must(await undo(owner.client, mergeId));

    expect(await snapshot([walkUp.personId, real.personId])).toEqual(before);
    const row = must(
      await system
        .from("person_merges")
        .select("undone_at")
        .eq("id", mergeId)
        .single(),
    );
    expect(row.undone_at).not.toBeNull();
  });

  it("refuses to undo the same merge twice", async () => {
    const { clubId, owner } = await clubWithOwner();
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const lose = await newPerson(clubId, { kind: "walk_up", phone: null });
    const mergeId = mergeIdOf(
      must(await merge(owner.client, keep.personId, lose.personId)),
    );
    must(await undo(owner.client, mergeId));

    expectRefused(await undo(owner.client, mergeId), "merge_not_found");
  });

  it("refuses a helper, even the one who merged", async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await giveHelper(owner, clubId, ["players"]);
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const lose = await newPerson(clubId, { kind: "walk_up", phone: null });
    const mergeId = mergeIdOf(
      must(await merge(helper.client, keep.personId, lose.personId)),
    );

    expectRefused(await undo(helper.client, mergeId), "not_allowed");
  });

  it("is blocked once the kept record was itself merged away", async () => {
    const { clubId, owner } = await clubWithOwner();
    const first = await newPerson(clubId, { kind: "walk_up", phone: null });
    const second = await newPerson(clubId, { kind: "walk_up", phone: null });
    const third = await newPerson(clubId, { kind: "walk_up", phone: null });
    const mergeId = mergeIdOf(
      must(await merge(owner.client, second.personId, first.personId)),
    );
    must(await merge(owner.client, third.personId, second.personId));

    expectRefused(await undo(owner.client, mergeId), "merge_undo_blocked");
  });

  it("is blocked when the moved sign in was later moved to a new number", async () => {
    const { clubId, owner } = await clubWithOwner();
    const walkUp = await newPerson(clubId, { kind: "walk_up", phone: null });
    const real = await newSignedInPerson(clubId);
    const mergeId = mergeIdOf(
      must(await merge(owner.client, walkUp.personId, real.personId)),
    );
    must(
      await owner.client.schema("api").rpc("move_phone", {
        request_id: rid(),
        person_id: walkUp.personId,
        phone: randomPhone(),
      }),
    );

    expectRefused(await undo(owner.client, mergeId), "merge_undo_blocked");
  });

  it("is blocked when the kept record gained a sign in on the phone the merge gave it", async () => {
    const { clubId, owner } = await clubWithOwner();
    const keep = await newPerson(clubId, { kind: "walk_up", phone: null });
    const lose = await newPerson(clubId, { kind: "walk_up", signedIn: false });
    const mergeId = mergeIdOf(
      must(await merge(owner.client, keep.personId, lose.personId)),
    );
    // The real holder of that phone signs up and claims the kept record.
    await newSignIn(lose.phone ?? "");
    const holder = await signIn(lose.phone ?? "");
    must(
      await holder.schema("api").rpc("complete_sign_up", {
        request_id: rid(),
        display_name: uniqueName("Holder"),
      }),
    );
    madeInSeedClub.push(keep.personId);
    const before = await snapshot([keep.personId, lose.personId]);

    expectRefused(await undo(owner.client, mergeId), "merge_undo_blocked");
    expect(await snapshot([keep.personId, lose.personId])).toEqual(before);
  });
});
