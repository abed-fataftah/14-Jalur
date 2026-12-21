import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";

function need(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not set. Start the local database (pnpm db:start) and fill .env.local.`,
    );
  }
  return value;
}

const options = { auth: { persistSession: false, autoRefreshToken: false } };

/** A visitor: the public key, no session. */
export function visitorClient() {
  return createClient<Database>(
    need("NEXT_PUBLIC_SUPABASE_URL"),
    need("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
    options,
  );
}

/** The server doing system work: the secret key. */
export function systemClient() {
  return createClient<Database>(
    need("NEXT_PUBLIC_SUPABASE_URL"),
    need("SUPABASE_SECRET_KEY"),
    options,
  );
}

/** Fixed test numbers and code from supabase/config.jsonc. They never call Twilio. */
export const TEST_PHONES = ["+60123456701", "+60123456702"] as const;
export const TEST_CODE = "123456";

/** A signed in person, through the same door as the app: phone number and code. */
export async function personClient(phone: string = TEST_PHONES[0]) {
  const client = visitorClient();
  const sent = await client.auth.signInWithOtp({ phone });
  if (sent.error) {
    throw sent.error;
  }
  const verified = await client.auth.verifyOtp({
    phone,
    token: TEST_CODE,
    type: "sms",
  });
  if (verified.error) {
    throw verified.error;
  }
  return client;
}
