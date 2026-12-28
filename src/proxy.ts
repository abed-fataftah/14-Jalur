import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { publicEnv } from "@/lib/env";

/**
 * The request proxy (called middleware before Next.js 16). Its one job is to
 * keep the Supabase session cookies fresh. It makes no access decisions:
 * those live in the read path and in the database functions.
 */
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    },
  );

  // Verifies the token and refreshes it when it is close to its end.
  await supabase.auth.getClaims();

  return response;
}

export const config = {
  // Skip static files, images and the system routes that carry no session.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|api/jobs/|api/twilio/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
