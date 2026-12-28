import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { buttonVariants } from "@/components/ui/button";
import { adminGate, holdsPower } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.home");
  return { title: t("title"), robots: { index: false, follow: false } };
}

// The owner pages' home (spec 0004, AC-14): the owner and active helpers with
// a live power. Feature 13 builds the full panel here.
export default async function AdminHomePage() {
  const caller = await getCaller();
  const gate = adminGate(caller, "/admin");
  if (gate.kind === "signIn") {
    redirect(gate.to);
  }
  if (gate.kind === "noAccess") {
    return (
      <SupportScreen
        kind="noAccess"
        viewer={toViewer(caller)}
        onRetry={undefined}
      />
    );
  }

  const t = await getTranslations("admin.home");

  return (
    <div className="flex flex-col items-start gap-3">
      <h1 className="type-title md:type-display">{t("title")}</h1>
      <p className="max-w-prose text-text-muted">{t("body")}</p>
      <div className="mt-3 flex flex-wrap gap-3">
        {holdsPower(gate.caller, "games") ? (
          <Link href="/" className={buttonVariants({ variant: "secondary" })}>
            {t("games")}
          </Link>
        ) : undefined}
        {holdsPower(gate.caller, "players") ? (
          <Link href="/admin/players" className={buttonVariants()}>
            {t("players")}
          </Link>
        ) : undefined}
      </div>
    </div>
  );
}
