import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { HoldingPage } from "@/components/shell/holding-page";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("holding.me");
  return { title: t("title"), robots: { index: false, follow: false } };
}

// A holding page until feature 5 (sign in) and feature 16 (the player card page).
export default function MePage() {
  return <HoldingPage titleKey="me.title" bodyKey="me.body" />;
}
