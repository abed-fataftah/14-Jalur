import { afterAll, describe, expect, it } from "vitest";
import {
  clientWithToken,
  forgetSeedClubMembers,
  newPerson,
  newSignIn,
  signIn,
  uniqueName,
  type Client,
} from "./accounts";
import { systemClient, visitorClient } from "./clients";
import {
  SEED_CLUB_ID,
  expectRefused,
  must,
  newClub,
  randomPhone,
  rid,
} from "./fixtures";

// Spec 0004 through the api wrappers: AC-1 (sign up makes one person and one
// member row), AC-6 (display names), AC-7 (one person per sign in, a proven
// phone only), AC-8 (taking over an owner entered record), AC-9 (the phone
// follows a number change), AC-19 (one request id, one result) and the live
// session check. Sign up always joins the seed club, so every person a test
// signs up is taken out of the seed club again afterwards.

const system = systemClient();
const madeInSeedClub: string[] = [];

afterAll(async () => {
  await forgetSeedClubMembers(madeInSeedClub);
});

function completeSignUp(
  client: Client,
  displayName: string,
  options: { readonly requestId?: string; readonly position?: string } = {},
) {
  return client.schema("api").rpc("complete_sign_up", {
    request_id: options.requestId ?? rid(),
    display_name: displayName,
    favourite_position: options.position ?? "any",
  });
}

/** A new phone sign in with no person, signed in. */
async function freshSignIn() {
  const { authUserId, phone } = await newSignIn();
  return { authUserId, phone, client: await signIn(phone) };
}

async function personOf(authUserId: string) {
  return must(
    await system
      .from("people")
      .select("id, full_name, phone, auth_user_id")
      .eq("auth_user_id", authUserId)
      .single(),
  );
}

async function seedMemberOf(personId: string) {
  return must(
    await system
      .from("club_members")
      .select("member_kind, role, status, display_name, favourite_position")
      .eq("club_id", SEED_CLUB_ID)
      .eq("person_id", personId)
      .single(),
  );
}

type SignUpResult = {
  status: string;
  person_id: string;
  member_id: string;
  claimed: boolean;
};

describe("api.complete_sign_up: a new person (AC-1)", () => {
  it("makes one person and one active player account in the seed club", async () => {
    const { authUserId, phone, client } = await freshSignIn();
    const name = uniqueName("Ali");

    const result = must(
      await completeSignUp(client, name, { position: "keeper" }),
    ) as SignUpResult;
    madeInSeedClub.push(result.person_id);

    expect(result).toMatchObject({ status: "ready", claimed: false });
    const person = await personOf(authUserId);
    expect(person).toEqual({
      id: result.person_id,
      full_name: name,
      phone,
      auth_user_id: authUserId,
    });
    expect(await seedMemberOf(person.id)).toEqual({
      member_kind: "account",
      role: "player",
      status: "active",
      display_name: name,
      favourite_position: "keeper",
    });
  });

  it("saves any as the favourite position when none is picked", async () => {
    const { authUserId, client } = await freshSignIn();

    const result = must(
      await client.schema("api").rpc("complete_sign_up", {
        request_id: rid(),
        display_name: uniqueName("Untouched"),
      }),
    ) as SignUpResult;
    madeInSeedClub.push(result.person_id);

    const person = await personOf(authUserId);
    expect((await seedMemberOf(person.id)).favourite_position).toBe("any");
  });

  it("tidies the name: ends trimmed and runs of spaces made one (AC-6)", async () => {
    const { authUserId, client } = await freshSignIn();
    const name = uniqueName("Zul");

    const result = must(
      await completeSignUp(client, `  ${name.replace(" ", "   ")} `),
    ) as SignUpResult;
    madeInSeedClub.push(result.person_id);

    expect((await personOf(authUserId)).full_name).toBe(name);
  });

  it.each(["", "   ", "Ali!", "<script>", "x".repeat(41)])(
    "refuses the name %j with invalid_input",
    async (name) => {
      const { client } = await freshSignIn();

      expectRefused(await completeSignUp(client, name), "invalid_input");
    },
  );

  it("refuses an unknown favourite position", async () => {
    const { client } = await freshSignIn();

    expectRefused(
      await completeSignUp(client, uniqueName("Pos"), { position: "striker" }),
      "invalid_input",
    );
  });
});

describe("api.complete_sign_up: display names (AC-6)", () => {
  it("refuses a name that differs only in capitals and accents, and suggests name 2", async () => {
    const base = uniqueName("Zul Hamid");
    const first = await freshSignIn();
    const made = must(await completeSignUp(first.client, base)) as SignUpResult;
    madeInSeedClub.push(made.person_id);
    const second = await freshSignIn();
    const clash = base.replace("Zul", "zúl").replace("Hamid", "HAMID");

    const result = await completeSignUp(second.client, clash);

    expect(result.error?.message).toBe("display_name_taken");
    expect(result.error?.details).toBe(`${clash} 2`);
  });

  it("suggests name 3 when name 2 is also taken", async () => {
    const base = uniqueName("Busy");
    for (const name of [base, `${base} 2`]) {
      const { client } = await freshSignIn();
      const made = must(await completeSignUp(client, name)) as SignUpResult;
      madeInSeedClub.push(made.person_id);
    }
    const { client } = await freshSignIn();

    const result = await completeSignUp(client, base);

    expect(result.error?.details).toBe(`${base} 3`);
  });
});

describe("api.complete_sign_up: one person per sign in (AC-7, AC-19)", () => {
  it("returns the stored result for a repeated request id", async () => {
    const { authUserId, client } = await freshSignIn();
    const requestId = rid();
    const name = uniqueName("Repeat");

    const first = must(await completeSignUp(client, name, { requestId }));
    const second = must(await completeSignUp(client, name, { requestId }));
    madeInSeedClub.push((first as SignUpResult).person_id);

    expect(second).toEqual(first);
    const people = must(
      await system.from("people").select("id").eq("auth_user_id", authUserId),
    );
    expect(people).toHaveLength(1);
  });

  it("makes one person and one member row from two calls at once", async () => {
    const { authUserId, client } = await freshSignIn();
    const name = uniqueName("Twice");

    const results = await Promise.all([
      completeSignUp(client, name),
      completeSignUp(client, name),
    ]);

    const people = must(
      await system.from("people").select("id").eq("auth_user_id", authUserId),
    );
    expect(people).toHaveLength(1);
    madeInSeedClub.push(people[0].id);
    const members = must(
      await system
        .from("club_members")
        .select("id")
        .eq("club_id", SEED_CLUB_ID)
        .eq("person_id", people[0].id),
    );
    expect(members).toHaveLength(1);
    expect(results.every((result) => result.error === null)).toBe(true);
  });

  it("refuses a request id another sign in already used", async () => {
    const requestId = rid();
    const first = await freshSignIn();
    const made = must(
      await completeSignUp(first.client, uniqueName("Owner of id"), {
        requestId,
      }),
    ) as SignUpResult;
    madeInSeedClub.push(made.person_id);
    const second = await freshSignIn();

    expectRefused(
      await completeSignUp(second.client, uniqueName("Thief"), { requestId }),
      "request_id_reused",
    );
  });

  it("refuses a visitor with no sign in", async () => {
    const result = await completeSignUp(visitorClient(), uniqueName("Anon"));

    expect(result.error).not.toBeNull();
    expect(result.data).toBeNull();
  });

  it("refuses a phone that a record with another sign in holds (account_unavailable)", async () => {
    const phone = randomPhone();
    const otherSignIn = await newSignIn();
    must(
      await system.from("people").insert({
        full_name: uniqueName("Holder"),
        phone,
        auth_user_id: otherSignIn.authUserId,
      }),
    );
    await newSignIn(phone);
    const lateClient = await signIn(phone);

    expectRefused(
      await completeSignUp(lateClient, uniqueName("Late")),
      "account_unavailable",
    );
  });
});

describe("api.complete_sign_up: taking over an owner entered record (AC-8)", () => {
  async function walkUpWithPhone(
    options: { readonly status?: "active" | "blocked" } = {},
  ) {
    return newPerson(SEED_CLUB_ID, {
      kind: "walk_up",
      signedIn: false,
      displayName: uniqueName("Faiz"),
      status: options.status,
    });
  }

  it("takes over the record: same person, now an account, full name kept", async () => {
    const record = await walkUpWithPhone();
    madeInSeedClub.push(record.personId);
    const before = must(
      await system
        .from("people")
        .select("full_name")
        .eq("id", record.personId)
        .single(),
    );
    const { authUserId } = await newSignIn(record.phone);
    const client = await signIn(record.phone ?? "");

    const result = must(
      await completeSignUp(client, record.displayName),
    ) as SignUpResult;

    expect(result).toMatchObject({
      person_id: record.personId,
      member_id: record.memberId,
      claimed: true,
    });
    const person = await personOf(authUserId);
    expect(person.id).toBe(record.personId);
    expect(person.full_name).toBe(before.full_name);
    expect((await seedMemberOf(record.personId)).member_kind).toBe("account");
  });

  it("keeps a blocked record blocked after the takeover", async () => {
    const record = await walkUpWithPhone({ status: "blocked" });
    madeInSeedClub.push(record.personId);
    await newSignIn(record.phone);
    const client = await signIn(record.phone ?? "");

    must(await completeSignUp(client, record.displayName));

    expect((await seedMemberOf(record.personId)).status).toBe("blocked");
  });

  it("refuses a removed record with account_unavailable", async () => {
    const record = await walkUpWithPhone();
    madeInSeedClub.push(record.personId);
    must(
      await system
        .from("club_members")
        .update({ status: "removed" })
        .eq("id", record.memberId),
    );
    await newSignIn(record.phone);
    const client = await signIn(record.phone ?? "");

    expectRefused(
      await completeSignUp(client, record.displayName),
      "account_unavailable",
    );
  });

  it("takes over a record with no member row in the seed club by adding one", async () => {
    const otherClub = await newClub();
    const record = await newPerson(otherClub, {
      kind: "walk_up",
      signedIn: false,
    });
    await newSignIn(record.phone);
    const client = await signIn(record.phone ?? "");
    const name = uniqueName("Joined");

    const result = must(await completeSignUp(client, name)) as SignUpResult;
    madeInSeedClub.push(record.personId);

    expect(result).toMatchObject({ person_id: record.personId, claimed: true });
    expect(await seedMemberOf(record.personId)).toMatchObject({
      member_kind: "account",
      display_name: name,
      status: "active",
    });
  });
});

describe("live sessions", () => {
  it("refuses a saved token once its session has signed out", async () => {
    const { client } = await freshSignIn();
    const session = await client.auth.getSession();
    const token = session.data.session?.access_token ?? "";
    await client.auth.signOut({ scope: "local" });

    const result = await completeSignUp(
      clientWithToken(token),
      uniqueName("Ghost"),
    );

    expectRefused(result, "not_signed_in");
  });

  it("tells the server a live session from a gone one", async () => {
    const { client } = await freshSignIn();
    const session = await client.auth.getSession();
    const token = session.data.session?.access_token ?? "";
    const sessionId = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
    ).session_id as string;

    const before = must(
      await system
        .schema("api")
        .rpc("system_session_alive", { session_id: sessionId }),
    );
    await client.auth.signOut({ scope: "local" });
    const after = await system
      .schema("api")
      .rpc("system_session_alive", { session_id: sessionId });

    expect(before).toBe(true);
    expect(after.data).toBe(false);
  });
});

describe("phone numbers (AC-9)", () => {
  it("copies a changed sign in phone to the person, with its +", async () => {
    const { authUserId, client } = await freshSignIn();
    const made = must(
      await completeSignUp(client, uniqueName("Mover")),
    ) as SignUpResult;
    madeInSeedClub.push(made.person_id);
    const next = randomPhone();

    const updated = await system.auth.admin.updateUserById(authUserId, {
      phone: next.slice(1),
    });

    expect(updated.error).toBeNull();
    expect((await personOf(authUserId)).phone).toBe(next);
  });

  it("refuses a change to a number another person holds", async () => {
    const { authUserId, phone, client } = await freshSignIn();
    const made = must(
      await completeSignUp(client, uniqueName("Stays")),
    ) as SignUpResult;
    madeInSeedClub.push(made.person_id);
    const taken = await newPerson(await newClub(), { signedIn: false });

    const updated = await system.auth.admin.updateUserById(authUserId, {
      phone: (taken.phone ?? "").slice(1),
    });

    expect(updated.error).not.toBeNull();
    expect((await personOf(authUserId)).phone).toBe(phone);
  });

  it("says whether a phone is free", async () => {
    const held = await newPerson(await newClub(), { signedIn: false });

    const free = must(
      await system
        .schema("api")
        .rpc("system_phone_free", { phone: randomPhone() }),
    );
    const taken = await system
      .schema("api")
      .rpc("system_phone_free", { phone: held.phone ?? "" });

    expect(free).toBe(true);
    expect(taken.data).toBe(false);
  });

  it("keeps system_phone_free away from a signed in person", async () => {
    const { client } = await freshSignIn();

    const result = await client
      .schema("api")
      .rpc("system_phone_free", { phone: randomPhone() });

    expect(result.error).not.toBeNull();
  });
});
