import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { HoldingPage } from "@/components/shell/holding-page";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("holding.signIn");
  return { title: t("title"), robots: { index: false, follow: false } };
}

// A holding page until feature 5 builds sign in.
export default function SignInPage() {
  return <HoldingPage titleKey="signIn.title" bodyKey="signIn.body" />;
}
