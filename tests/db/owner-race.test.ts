import { Client as PgClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uniqueName } from "./accounts";
import { newClub, randomPhone, rid } from "./fixtures";

// Spec 0004, AC-11: two first runs of the owner script for one club, at the
// same moment. Each run needs its own open transaction, so these tests talk
// to Postgres straight, the way powers.test.ts does.

const DB_URL =
  process.env.SUPABASE_DB_URL ??
  "postgresql://postgres:postgres@127.0.0.1:54422/postgres";

const first = new PgClient({ connectionString: DB_URL });
const second = new PgClient({ connectionString: DB_URL });

beforeAll(async () => {
  await Promise.all([first.connect(), second.connect()]);
});

afterAll(async () => {
  await Promise.all([first.end(), second.end()]);
});

const SET_OWNER =
  "select app.system_set_owner(app.system_actor(), $1::uuid, $2::uuid, $3::text, $4::text) as result";

describe("app.system_set_owner, two first runs at once (AC-11)", () => {
  it("lets the second run wait and then move the new owner's phone, with no raw error", async () => {
    const clubId = await newClub();
    const firstPhone = randomPhone();
    const secondPhone = randomPhone();

    await first.query("begin");
    await first.query(SET_OWNER, [
      rid(),
      clubId,
      firstPhone,
      uniqueName("Boss"),
    ]);
    const late = second
      .query<{ result: { status: string } }>(SET_OWNER, [
        rid(),
        clubId,
        secondPhone,
        uniqueName("Boss"),
      ])
      .then(
        (rows) => rows.rows[0]?.result.status ?? "none",
        (error: unknown) =>
          error instanceof Error ? error.message : String(error),
      );
    await new Promise((resolve) => setTimeout(resolve, 300));
    await first.query("commit");

    expect(await late).toBe("owner_moved");
    const owners = await first.query<{ phone: string }>(
      "select p.phone from public.club_members m join public.people p on p.id = m.person_id where m.club_id = $1 and m.role = 'owner'",
      [clubId],
    );
    expect(owners.rows).toEqual([{ phone: secondPhone }]);
  });
});
