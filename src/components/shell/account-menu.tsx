import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Viewer } from "@/lib/auth/viewer";

type AccountMenuProps = {
  readonly viewer: Viewer;
};

/** The right end of the top bar: Sign in for a visitor, the account menu for a player. */
export function AccountMenu({ viewer }: AccountMenuProps) {
  const t = useTranslations("shell");

  if (viewer.kind === "visitor") {
    return (
      <Link
        href="/sign-in"
        className="inline-flex h-11 items-center rounded-md border border-edge bg-surface-2 px-4 text-text transition-colors duration-(--dur-fast-2) ease-(--ease-standard) type-label hover:border-text-muted"
      >
        {t("nav.signIn")}
      </Link>
    );
  }

  return undefined;
}
