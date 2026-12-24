import { Client as PgClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPerson } from "./accounts";
import { newClub } from "./fixtures";

// Spec 0004, AC-13 (helper powers) and AC-15 (nobody handles their own
// money), against app.require_power itself. The function is not in the Data
// API, and today only api.merge_people calls it (the players power, covered
// end to end in merges.test.ts). So these tests call it straight through a
// Postgres connection, which lets them check every power, including the
// payments and cash checks that later features will lean on. Each test makes
// its own club.

// The local database from supabase/config.jsonc. CI starts the same one.
const DB_URL =
  process.env.SUPABASE_DB_URL ??
  "postgresql://postgres:postgres@127.0.0.1:54422/postgres";

const POWERS = [
  "bookings",
  "games",
  "payments",
  "cash",
  "players",
  "team",
] as const;
type Power = (typeof POWERS)[number];
const MONEY_POWERS: readonly Power[] = ["payments", "cash"];

const db = new PgClient({ connectionString: DB_URL });

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

/**
 * Runs the check as a person. Gives "passed", or the business error name the
 * database raised.
 */
async function check(
  actorPersonId: string,
  clubId: string,
  power: string | null,
  subjectPersonId?: string,
): Promise<string> {
  try {
    await db.query(
      "select app.require_power(row('person', $1::uuid)::app.actor, $2::uuid, $3::text, $4::uuid)",
      [actorPersonId, clubId, power, subjectPersonId ?? null],
    );
    return "passed";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Runs the check as the system actor. */
async function checkAsSystem(
  clubId: string,
  power: string | null,
): Promise<string> {
  try {
    await db.query(
      "select app.require_power(app.system_actor(), $1::uuid, $2::text, null)",
      [clubId, power],
    );
    return "passed";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Gives a member live power rows, as set_helper_powers would. */
async function grant(
  clubId: string,
  memberId: string,
  grantedBy: string,
  powers: readonly Power[],
): Promise<void> {
  for (const power of powers) {
    await db.query(
      "insert into public.helper_powers (club_id, member_id, power, granted_by_person_id) values ($1, $2, $3, $4)",
      [clubId, memberId, power, grantedBy],
    );
  }
}

async function setStatus(memberId: string, status: string): Promise<void> {
  await db.query("update public.club_members set status = $1 where id = $2", [
    status,
    memberId,
  ]);
}

async function liveRowCount(memberId: string): Promise<number> {
  const result = await db.query<{ count: string }>(
    "select count(*) from public.helper_powers where member_id = $1 and revoked_at is null",
    [memberId],
  );
  return Number(result.rows[0]?.count ?? 0);
}

/** A club with an owner, and a player whose money is not anyone else's. */
async function club() {
  const clubId = await newClub();
  const owner = await newPerson(clubId, { role: "owner", signedIn: false });
  const other = await newPerson(clubId, { signedIn: false });
  return { clubId, owner, other };
}

async function helperWith(
  clubId: string,
  ownerPersonId: string,
  powers: readonly Power[],
) {
  const helper = await newPerson(clubId, { role: "helper", signedIn: false });
  await grant(clubId, helper.memberId, ownerPersonId, powers);
  return helper;
}

describe("app.require_power: who passes (AC-13)", () => {
  it("lets the owner pass every power", async () => {
    const { clubId, owner, other } = await club();

    for (const power of POWERS) {
      const subject = MONEY_POWERS.includes(power) ? other.personId : undefined;
      expect(await check(owner.personId, clubId, power, subject)).toBe(
        "passed",
      );
    }
  });

  it("lets the system pass, even with no club member behind it", async () => {
    const { clubId } = await club();

    expect(await checkAsSystem(clubId, "players")).toBe("passed");
  });

  it("lets a helper pass only the powers they hold live", async () => {
    const { clubId, owner, other } = await club();
    const helper = await helperWith(clubId, owner.personId, ["cash", "games"]);

    expect(await check(helper.personId, clubId, "cash", other.personId)).toBe(
      "passed",
    );
    expect(await check(helper.personId, clubId, "games")).toBe("passed");
    expect(
      await check(helper.personId, clubId, "payments", other.personId),
    ).toBe("not_allowed");
    for (const power of ["bookings", "players", "team"]) {
      expect(await check(helper.personId, clubId, power)).toBe("not_allowed");
    }
  });

  it("refuses a helper whose power was revoked", async () => {
    const { clubId, owner } = await club();
    const helper = await helperWith(clubId, owner.personId, ["players"]);
    await db.query(
      "update public.helper_powers set revoked_at = now(), revoked_by_person_id = $1 where member_id = $2",
      [owner.personId, helper.memberId],
    );

    expect(await check(helper.personId, clubId, "players")).toBe("not_allowed");
  });

  it("refuses a helper with no powers", async () => {
    const { clubId } = await club();
    const helper = await newPerson(clubId, { role: "helper", signedIn: false });

    expect(await check(helper.personId, clubId, "bookings")).toBe(
      "not_allowed",
    );
  });

  it("refuses a player, even one with a stray power row", async () => {
    const { clubId, owner } = await club();
    const player = await newPerson(clubId, { signedIn: false });
    await grant(clubId, player.memberId, owner.personId, ["players"]);

    expect(await check(player.personId, clubId, "players")).toBe("not_allowed");
  });

  it("refuses a person who is not a member of the club", async () => {
    const { clubId } = await club();
    const { owner: ownerElsewhere } = await club();

    expect(await check(ownerElsewhere.personId, clubId, "players")).toBe(
      "not_allowed",
    );
  });

  it("refuses the owner of another club", async () => {
    const { clubId: firstClub } = await club();
    const { owner: secondOwner } = await club();

    expect(await check(secondOwner.personId, firstClub, "games")).toBe(
      "not_allowed",
    );
  });
});

describe("app.require_power: blocked and gone members (AC-13)", () => {
  it("refuses a blocked helper, keeps their power rows, and lets them pass again once unblocked", async () => {
    const { clubId, owner, other } = await club();
    const helper = await helperWith(clubId, owner.personId, ["cash"]);

    await setStatus(helper.memberId, "blocked");
    expect(await check(helper.personId, clubId, "cash", other.personId)).toBe(
      "not_allowed",
    );
    expect(
      await check(helper.personId, clubId, "payments", other.personId),
    ).toBe("not_allowed");
    expect(await liveRowCount(helper.memberId)).toBe(1);

    await setStatus(helper.memberId, "active");
    expect(await check(helper.personId, clubId, "cash", other.personId)).toBe(
      "passed",
    );
  });

  it("refuses a blocked owner", async () => {
    const { clubId, owner } = await club();
    await setStatus(owner.memberId, "blocked");

    expect(await check(owner.personId, clubId, "games")).toBe("not_allowed");
  });

  it.each(["merged", "removed"])(
    "refuses a %s helper who still has power rows",
    async (status) => {
      const { clubId, owner } = await club();
      const helper = await helperWith(clubId, owner.personId, ["players"]);
      await setStatus(helper.memberId, status);

      expect(await check(helper.personId, clubId, "players")).toBe(
        "not_allowed",
      );
      expect(await liveRowCount(helper.memberId)).toBe(1);
    },
  );
});

describe("app.require_power: bad input", () => {
  it.each([["refunds"], [""], [null]])(
    "refuses the unknown power %j with invalid_input",
    async (power) => {
      const { clubId, owner } = await club();

      expect(await check(owner.personId, clubId, power)).toBe("invalid_input");
    },
  );

  it("lets the system through before it reads the power name", async () => {
    const { clubId } = await club();

    // The system passes before the power name is read, by design: it is
    // trusted server code. This pins that order so a change is noticed.
    expect(await checkAsSystem(clubId, "refunds")).toBe("passed");
  });
});

describe("app.require_power: nobody handles their own money (AC-15)", () => {
  it.each(MONEY_POWERS)(
    "refuses a %s check that names no person, with invalid_input",
    async (power) => {
      const { clubId, owner } = await club();
      const helper = await helperWith(clubId, owner.personId, [power]);

      expect(await check(owner.personId, clubId, power)).toBe("invalid_input");
      expect(await check(helper.personId, clubId, power)).toBe("invalid_input");
    },
  );

  it.each(MONEY_POWERS)(
    "refuses the owner handling their own %s",
    async (power) => {
      const { clubId, owner } = await club();

      expect(await check(owner.personId, clubId, power, owner.personId)).toBe(
        "own_payment_not_allowed",
      );
    },
  );

  it.each(MONEY_POWERS)(
    "refuses a helper with %s handling their own money",
    async (power) => {
      const { clubId, owner } = await club();
      const helper = await helperWith(clubId, owner.personId, [power]);

      expect(await check(helper.personId, clubId, power, helper.personId)).toBe(
        "own_payment_not_allowed",
      );
    },
  );

  it("refuses a helper handling their own guest's money, since they pay for that guest", async () => {
    const { clubId, owner } = await club();
    const helper = await helperWith(clubId, owner.personId, ["cash"]);
    const guest = await newPerson(clubId, {
      kind: "guest",
      phone: null,
      signedIn: false,
      responsiblePersonId: helper.personId,
    });

    expect(await check(helper.personId, clubId, "cash", guest.personId)).toBe(
      "own_payment_not_allowed",
    );
  });

  it("refuses the owner handling their own guest's payments", async () => {
    const { clubId, owner } = await club();
    const guest = await newPerson(clubId, {
      kind: "guest",
      phone: null,
      signedIn: false,
      responsiblePersonId: owner.personId,
    });

    expect(
      await check(owner.personId, clubId, "payments", guest.personId),
    ).toBe("own_payment_not_allowed");
  });

  it("refuses money of a record that was merged into the actor", async () => {
    const { clubId, owner } = await club();
    const old = await newPerson(clubId, {
      kind: "walk_up",
      phone: null,
      signedIn: false,
    });
    await db.query(
      "update public.people set merged_into_id = $1 where id = $2",
      [owner.personId, old.personId],
    );

    expect(await check(owner.personId, clubId, "payments", old.personId)).toBe(
      "own_payment_not_allowed",
    );
  });

  it("lets a helper handle someone else's guest's money", async () => {
    const { clubId, owner, other } = await club();
    const helper = await helperWith(clubId, owner.personId, ["cash"]);
    const guest = await newPerson(clubId, {
      kind: "guest",
      phone: null,
      signedIn: false,
      responsiblePersonId: other.personId,
    });

    expect(await check(helper.personId, clubId, "cash", guest.personId)).toBe(
      "passed",
    );
  });

  it("refuses a subject that does not exist", async () => {
    const { clubId, owner } = await club();

    expect(
      await check(owner.personId, clubId, "payments", crypto.randomUUID()),
    ).toBe("person_not_found");
  });

  it("refuses a non member before looking at whose money it is", async () => {
    const { clubId } = await club();
    const { owner: outsider } = await club();

    expect(
      await check(outsider.personId, clubId, "payments", outsider.personId),
    ).toBe("not_allowed");
  });
});

describe("app.require_power: closed to the browser", () => {
  it("is not executable by the authenticated or anon roles", async () => {
    const result = await db.query<{ role: string; allowed: boolean }>(
      `select r.role,
              has_function_privilege(r.role, 'app.require_power(app.actor, uuid, text, uuid)', 'execute') as allowed
         from (values ('anon'), ('authenticated')) as r (role)`,
    );

    expect(result.rows).toEqual([
      { role: "anon", allowed: false },
      { role: "authenticated", allowed: false },
    ]);
  });
});
