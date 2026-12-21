import { createBrowserClient } from "@supabase/ssr";
import type { Database } from "@/lib/database.types";
import { publicEnv } from "@/lib/env";

/** The browser client. Used only for sign in and live signals, never to read tables. */
export function createSupabaseBrowserClient() {
  return createBrowserClient<Database, "api">(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    { db: { schema: "api" } },
  );
}
