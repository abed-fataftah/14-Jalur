// Makes the person with this phone the club's owner (spec 0004, AC-11).
//
//   pnpm owner:set +60123456789 "Display name"
//
// Runs with the secret key from the env file, so only someone holding it can
// set or move the owner. No app action can. It prints what it will do and
// asks to confirm. To aim at a cloud project, run it with that project's env
// file: node --env-file=.env.test scripts/set-owner.ts ...
import { randomUUID } from "node:crypto";
import { argv, env, exit, stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { createClient } from "@supabase/supabase-js";

const E164 = /^\+[1-9][0-9]{7,14}$/;

function need(name: string): string {
  const value = env[name];
  if (value === undefined || value === "") {
    console.error(`${name} is not set in the env file.`);
    exit(1);
  }
  return value;
}

const [phone = "", ...nameParts] = argv.slice(2);
const displayName = nameParts.join(" ").trim();

if (!E164.test(phone) || displayName === "") {
  console.error(
    'Usage: pnpm owner:set <phone in E.164, like +60123456789> "<display name>"',
  );
  exit(1);
}

const url = need("NEXT_PUBLIC_SUPABASE_URL");
const secretKey = need("SUPABASE_SECRET_KEY");
const clubId = need("DEFAULT_CLUB_ID");

console.log(`Database: ${url}`);
console.log(`Club:     ${clubId}`);
console.log(`Phone:    ${phone}`);
console.log(`Name:     ${displayName}`);

const prompt = createInterface({ input: stdin, output: stdout });
const answer = await prompt.question("Make this person the owner? Type yes: ");
prompt.close();
if (answer.trim().toLowerCase() !== "yes") {
  console.log("Nothing changed.");
  exit(0);
}

const supabase = createClient(url, secretKey, {
  auth: { persistSession: false, autoRefreshToken: false },
  db: { schema: "api" },
});

const { data, error } = await supabase.rpc("system_set_owner", {
  request_id: randomUUID(),
  club_id: clubId,
  phone,
  display_name: displayName,
});

if (error) {
  console.error(`Refused: ${error.message}`);
  exit(1);
}

const status =
  typeof data === "object" && data !== null && "status" in data
    ? String(data.status)
    : "done";
const messages: Record<string, string> = {
  owner_set:
    "Done. This person is the owner. They sign in with this phone to open /admin.",
  no_change: "No change: this phone already belongs to the owner.",
  owner_moved:
    "Done. The owner's account moved to this phone. Every session on the old phone has ended.",
};
console.log(messages[status] ?? `Done (${status}).`);
