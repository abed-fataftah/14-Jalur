import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Who is asking, in a read. Every query function takes a Caller as its first
 * argument. Feature 5 adds the person record (id and role) to the person kind.
 */
export type Caller =
  { kind: "visitor" } | { kind: "person"; authUserId: string };

export const VISITOR: Caller = { kind: "visitor" };

/**
 * The one way to learn who is asking. It verifies the session with
 * getClaims(), which checks the token's signature. Never use getSession()
 * for this: it trusts the cookie without checking it.
 */
export async function getCaller(): Promise<Caller> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getClaims();

  if (error || !data?.claims?.sub) {
    return VISITOR;
  }
  return { kind: "person", authUserId: data.claims.sub };
}
