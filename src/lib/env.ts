import { z } from "zod";

/**
 * The one place that reads app settings. A missing or broken setting stops
 * the app at start with a clear message (see src/instrumentation.ts).
 */

const publicSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
  NEXT_PUBLIC_SITE_URL: z.url(),
  // The Cloudflare Turnstile widget on the sign in page. Local and CI use
  // Cloudflare's always pass test key.
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: z.string().min(1),
});

const serverSchema = z.object({
  SUPABASE_SECRET_KEY: z.string().min(1),
  JOBS_SECRET: z.string().min(16),
  // The club used when no record or membership names one.
  DEFAULT_CLUB_ID: z.uuid(),
  // The first channel a sign in code goes by. "sms" until WhatsApp codes are
  // confirmed to work in that environment (spec 0004).
  SIGN_IN_CHANNEL: z.enum(["whatsapp", "sms"]),
  // Optional until feature 9 sends notices.
  TWILIO_ACCOUNT_SID: z.string().min(1).optional(),
  TWILIO_AUTH_TOKEN: z.string().min(1).optional(),
  TWILIO_WHATSAPP_FROM: z.string().min(1).optional(),
  // "on" serves the component gallery at /dev/ui. Never set in production.
  UI_GALLERY: z.string().min(1).optional(),
  // Reads receipt pictures (spec 0008, child 4). Optional: without it the
  // app runs and readings fail as unreadable. Never logged.
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
});

function parse<T extends z.ZodType>(
  schema: T,
  values: Record<string, string | undefined>,
): z.infer<T> {
  // An empty value in .env counts as "not set".
  const cleaned = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      value === "" ? undefined : value,
    ]),
  );
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    const lines = result.error.issues.map(
      (issue) => `  ${issue.path.join(".")}: ${issue.message}`,
    );
    throw new Error(
      `App settings are missing or wrong. Check .env.local against .env.example.\n${lines.join("\n")}`,
    );
  }
  return result.data;
}

/** Settings the browser may see. Each name is written out in full so Next.js can inline it. */
export const publicEnv = parse(publicSchema, {
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
});

let cachedServerEnv: z.infer<typeof serverSchema> | undefined;

/** Server only settings. Never call this from code that runs in the browser. */
export function serverEnv(): z.infer<typeof serverSchema> {
  if (typeof window !== "undefined") {
    throw new Error("serverEnv() was called in the browser.");
  }
  cachedServerEnv ??= parse(serverSchema, {
    SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
    JOBS_SECRET: process.env.JOBS_SECRET,
    DEFAULT_CLUB_ID: process.env.DEFAULT_CLUB_ID,
    SIGN_IN_CHANNEL: process.env.SIGN_IN_CHANNEL,
    TWILIO_ACCOUNT_SID: process.env.TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN: process.env.TWILIO_AUTH_TOKEN,
    TWILIO_WHATSAPP_FROM: process.env.TWILIO_WHATSAPP_FROM,
    UI_GALLERY: process.env.UI_GALLERY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  });
  return cachedServerEnv;
}
