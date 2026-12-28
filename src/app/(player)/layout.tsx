import { PlayerShell } from "@/components/shell/player-shell";
import { NoticeBellSlot } from "@/features/notices/components/notice-bell-slot";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";

export default async function PlayerLayout({ children }: LayoutProps<"/">) {
  const caller = await getCaller();

  return (
    <PlayerShell
      viewer={toViewer(caller)}
      bell={<NoticeBellSlot caller={caller} />}
    >
      {children}
    </PlayerShell>
  );
}
