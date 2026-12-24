import { Client as PgClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  FORMATION_PRESETS,
  generatedLines,
  parseFormation,
  type PlayersPerSide,
} from "@/lib/pitch/formations";
import { spotPositions } from "@/lib/pitch/positions";
import { spotRoles } from "@/lib/pitch/roles";

// Spec 0005, AC-2 and the key invariant "app.spot_roles and spotRoles agree".
// The spot layout lives twice: in Postgres for the data, in TypeScript for
// the form preview. This holds them together for every preset, every spot
// count from 2n to 3n, with positions matter on and off. The pure helpers
// have no grant, so the test reads them over a direct Postgres connection.

const DB_URL =
  process.env.SUPABASE_DB_URL ??
  "postgresql://postgres:postgres@127.0.0.1:54422/postgres";

const db = new PgClient({ connectionString: DB_URL });

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

const CASES = (
  Object.entries(FORMATION_PRESETS) as [string, readonly string[]][]
).flatMap(([side, formations]) => {
  const perSide = Number(side) as PlayersPerSide;
  return formations.map((formation) => ({ perSide, formation }));
});

describe("app.spot_roles and spotRoles", () => {
  it.each(CASES)(
    "agree for $perSide a side, $formation, every spot count, positions on and off",
    async ({ perSide, formation }) => {
      for (let limit = 2 * perSide; limit <= 3 * perSide; limit += 1) {
        for (const positionsMatter of [true, false]) {
          const { rows } = await db.query<{ slot_no: number; role: string }>(
            "select slot_no, role from app.spot_roles($1, $2, $3, $4)",
            [perSide, formation, limit, positionsMatter],
          );
          const fromSql = rows.map((row) => ({
            slotNo: row.slot_no,
            role: row.role,
          }));
          expect(fromSql).toEqual(
            spotRoles(perSide, formation, limit, positionsMatter),
          );
        }
      }
    },
  );

  it.each(CASES)(
    "put the same slots on the pitch as spotPositions for $perSide a side, $formation",
    ({ perSide, formation }) => {
      const parsed = parseFormation(formation, perSide);
      expect(parsed.ok).toBe(true);
      const lines = parsed.ok ? parsed.lines : [];
      const limit = 3 * perSide;
      const positions = spotPositions("two-sides", lines, limit);
      const roles = spotRoles(perSide, formation, limit, true);
      positions.forEach((position, index) => {
        const role = roles[index]?.role;
        if (position.place === "pitch") {
          expect(role).toBe(position.lineRole);
        } else {
          expect(role).toBe("any");
        }
      });
    },
  );
});

describe("app.default_formation and app.formation_valid", () => {
  it.each([3, 4, 5, 6, 7, 8, 9, 10, 11])(
    "gives a valid formation for %i a side: the first preset, else the generated lines",
    async (perSide) => {
      const { rows } = await db.query<{ formation: string; valid: boolean }>(
        "select app.default_formation($1) as formation, app.formation_valid(app.default_formation($1), $1) as valid",
        [perSide],
      );
      const expected =
        FORMATION_PRESETS[perSide as PlayersPerSide]?.[0] ??
        generatedLines(perSide).join("-");
      expect(rows[0]).toEqual({ formation: expected, valid: true });
    },
  );

  it.each([
    ["4-4-2", 11, true],
    ["4-4-2", 7, false],
    ["2-3-1", 7, true],
    ["6-3-1", 11, false],
    ["1-1-1-1-1", 6, false],
    ["2-3-1 ", 7, false],
    ["", 7, false],
  ] as const)(
    "judges %s for %i a side as parseFormation does",
    async (formation, perSide, valid) => {
      const { rows } = await db.query<{ valid: boolean }>(
        "select app.formation_valid($1, $2) as valid",
        [formation, perSide],
      );
      expect(rows[0]?.valid).toBe(valid);
      expect(parseFormation(formation, perSide).ok).toBe(valid);
    },
  );
});
