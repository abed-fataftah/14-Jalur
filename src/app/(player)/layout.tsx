import { PlayerShell } from "@/components/shell/player-shell";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";

export default async function PlayerLayout({ children }: LayoutProps<"/">) {
  const viewer = toViewer(await getCaller());

  return <PlayerShell viewer={viewer}>{children}</PlayerShell>;
}
