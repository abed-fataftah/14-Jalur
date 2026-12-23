import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Viewer } from "@/lib/auth/viewer";
import { PlayerMenuLazy } from "./player-menu-lazy";

type AccountMenuProps = {
  readonly viewer: Viewer;
  readonly look: "player" | "owner";
};

/**
 * The right end of the top bar. A visitor gets a Sign in link, and a person
 * who proved their phone but has no card yet gets Finish sign up, both drawn
 * on the server. A player gets the account menu, the only part that needs the menu
 * code in the browser (this keeps the first load of "/" in budget, AC-18).
 */
export function AccountMenu({ viewer, look }: AccountMenuProps) {
  const t = useTranslations("shell");

  if (viewer.kind !== "player") {
    return (
      <Link
        href="/sign-in"
        className="inline-flex h-11 items-center rounded-md border border-edge bg-surface-2 px-4 text-text transition-colors duration-(--dur-fast-2) ease-(--ease-standard) type-label hover:border-text-muted"
      >
        {viewer.kind === "visitor" ? t("nav.signIn") : t("nav.finishSignUp")}
      </Link>
    );
  }

  return (
    <PlayerMenuLazy
      displayName={viewer.displayName}
      canAdmin={viewer.canAdmin}
      look={look}
    />
  );
}
