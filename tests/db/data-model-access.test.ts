import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/lib/database.types";
import { TEST_PHONES, personClient, visitorClient } from "./clients";
import { SEED_CLUB_ID, rid } from "./fixtures";

// Spec 0002 AC-16: no browser role can read a data model table or view, or
// run a system wrapper. Only the server's secret key can.

const TABLES_AND_VIEWS = [
  "clubs",
  "people",
  "club_members",
  "person_merges",
  "fields",
  "games",
  "spots",
  "bookings",
  "charges",
  "payments",
  "allocations",
  "payment_draws",
  "charge_states",
  "payment_states",
] as const;

const SEED_PERSON = "00000000-0000-4000-8000-0000000000a2";
const SEED_ID = "00000000-0000-4000-8000-0000000000c1";
const NOW = new Date().toISOString();

type Client = SupabaseClient<Database>;

const WRAPPER_CALLS: readonly (readonly [
  string,
  (client: Client) => PromiseLike<{ error: unknown }>,
])[] = [
  [
    "system_add_charge",
    (client) =>
      client.schema("api").rpc("system_add_charge", {
        request_id: rid(),
        club_id: SEED_CLUB_ID,
        person_id: SEED_PERSON,
        pot: "social",
        kind: "adjustment",
        amount_sen: 100,
        reason: "access test",
      }),
  ],
  [
    "system_record_payment",
    (client) =>
      client.schema("api").rpc("system_record_payment", {
        request_id: rid(),
        club_id: SEED_CLUB_ID,
        payer_person_id: SEED_PERSON,
        direction: "in",
        method: "transfer",
        amount_sen: 100,
      }),
  ],
  [
    "system_balance",
    (client) =>
      client.schema("api").rpc("system_balance", {
        club_id: SEED_CLUB_ID,
        person_id: SEED_PERSON,
      }),
  ],
  [
    "system_reverse_charge",
    (client) =>
      client.schema("api").rpc("system_reverse_charge", {
        request_id: rid(),
        charge_id: SEED_ID,
        reason: "access test",
      }),
  ],
  [
    "system_reverse_payment",
    (client) =>
      client.schema("api").rpc("system_reverse_payment", {
        request_id: rid(),
        payment_id: SEED_ID,
        reason: "access test",
      }),
  ],
  [
    "system_money_by_pot",
    (client) =>
      client.schema("api").rpc("system_money_by_pot", {
        club_id: SEED_CLUB_ID,
        from_time: "2000-01-01T00:00:00Z",
        to_time: NOW,
      }),
  ],
];

describe.each([
  ["a visitor", async () => visitorClient()],
  // The second test phone: the foundation tests sign in with the first, and
  // the auth server limits how often one phone may ask for a code.
  ["a signed in person", async () => personClient(TEST_PHONES[1])],
] as const)("access for %s (AC-16)", (_who, makeClient) => {
  let client: Client;

  beforeAll(async () => {
    client = await makeClient();
  });

  it.each(TABLES_AND_VIEWS)("cannot read %s", async (name) => {
    // Tables and views have different builder types; a plain read is the same.
    const { data, error } = await client
      .from(name as "clubs")
      .select("*")
      .limit(1);

    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });

  it.each(WRAPPER_CALLS)("cannot run api.%s", async (_name, call) => {
    const { error } = await call(client);

    expect(error).not.toBeNull();
  });
});
