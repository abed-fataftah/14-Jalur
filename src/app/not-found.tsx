import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PlayerShell } from "@/components/shell/player-shell";
import { SupportScreen } from "@/components/shell/support-screen";
import { NoticeBellSlot } from "@/features/notices/components/notice-bell-slot";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("support.notFound");
  return { title: t("title"), robots: { index: false, follow: false } };
}

// Any unknown address. Next.js answers it with status 404.
export default async function NotFound() {
  const caller = await getCaller();
  const viewer = toViewer(caller);

  return (
    <PlayerShell viewer={viewer} bell={<NoticeBellSlot caller={caller} />}>
      <SupportScreen kind="notFound" viewer={viewer} onRetry={undefined} />
    </PlayerShell>
  );
}
