import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("support.noAccess");
  return { title: t("title"), robots: { index: false, follow: false } };
}

// Every path under /admin. Until feature 5 adds roles, every caller is denied:
// a missed check later can never open an admin page by accident.
export default async function AdminGatePage() {
  const viewer = toViewer(await getCaller());

  return <SupportScreen kind="noAccess" viewer={viewer} onRetry={undefined} />;
}
