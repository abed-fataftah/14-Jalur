import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SignInFlow } from "@/features/sign-in/components/sign-in-flow";
import {
  getClaimableRecord,
  getSignInSettings,
} from "@/features/sign-in/queries";
import { getCaller } from "@/lib/auth/caller";
import { safeNext, withSpot } from "@/lib/auth/safe-next";
import { publicEnv } from "@/lib/env";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("signIn");
  return { title: t("titlePlain"), robots: { index: false, follow: false } };
}

function one(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

// Sign in (pages/sign-in.md). A person goes straight to next. A person who
// proved their phone but has no card yet sees step 3, with no new code.
export default async function SignInPage({
  searchParams,
}: PageProps<"/sign-in">) {
  const params = await searchParams;
  const spot = one(params.spot);
  const nextPath = withSpot(safeNext(one(params.next)), spot);
  const caller = await getCaller();

  if (caller.kind === "person") {
    redirect(nextPath);
  }

  const [settings, prefilledName] = await Promise.all([
    getSignInSettings(caller),
    getClaimableRecord(caller),
  ]);

  return (
    <SignInFlow
      initialStep={caller.kind === "unfinished" ? "card" : "phone"}
      nextPath={nextPath}
      titleKey={spot === undefined ? "titlePlain" : "title"}
      allowedCountries={settings.allowedCountries}
      channel={settings.channel}
      siteKey={publicEnv.NEXT_PUBLIC_TURNSTILE_SITE_KEY}
      prefilledName={prefilledName}
    />
  );
}
