import { SupportScreen } from "@/components/shell/support-screen";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";

// notFound() on a player page, such as a game that is not there. It shows
// inside the player shell of the layout, so it draws no shell of its own (the
// root not found screen does, for addresses no route matches).
export default async function PlayerNotFound() {
  const viewer = toViewer(await getCaller());

  return <SupportScreen kind="notFound" viewer={viewer} onRetry={undefined} />;
}
