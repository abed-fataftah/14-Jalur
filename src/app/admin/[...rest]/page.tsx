import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { getCaller } from "@/lib/auth/caller";
import { signInPath } from "@/lib/auth/safe-next";
import { toViewer } from "@/lib/auth/viewer";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("support.noAccess");
  return { title: t("title"), robots: { index: false, follow: false } };
}

// Every admin path no feature has built yet. A visitor signs in first;
// everyone else is denied, so a missed check can never open a page by accident.
export default async function AdminGatePage() {
  const caller = await getCaller();
  if (caller.kind !== "person") {
    redirect(signInPath("/admin"));
  }

  return (
    <SupportScreen
      kind="noAccess"
      viewer={toViewer(caller)}
      onRetry={undefined}
    />
  );
}
