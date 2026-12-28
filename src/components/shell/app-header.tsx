import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import type { Viewer } from "@/lib/auth/viewer";
import { AccountMenu } from "./account-menu";
import type { NavCounts } from "./nav-links";
import { TopNav } from "./top-nav";

type AppHeaderProps = {
  readonly viewer: Viewer;
  readonly look: "player" | "owner";
  /** Replaces the middle of the bar, so a page can show its own phone top bar later. */
  readonly children?: ReactNode;
  /** The notices bell, drawn before the account control (player look). */
  readonly bell?: ReactNode;
  /** Counts on the shell links, such as failed messages (owner look). */
  readonly navCounts?: NavCounts;
};

const VIEW_AS_PLAYER_LINK =
  "inline-flex min-h-11 items-center type-label whitespace-nowrap text-text transition-colors duration-(--dur-fast-2) ease-(--ease-standard) hover:text-highlight";

/**
 * The sticky top bar: logo and wordmark, the shell links, and the account
 * control. Player look: 52 high under 768, 64 from 768, links from 768.
 * Owner look: an Owner tag, the owner links in the bar under 1024 (in a second
 * row under 768, so a 320 wide screen never scrolls sideways), and View as
 * player from 1024.
 */
export function AppHeader({
  viewer,
  look,
  children,
  bell,
  navCounts,
}: AppHeaderProps) {
  const t = useTranslations();
  const owner = look === "owner";

  return (
    <header className="sticky top-0 z-(--j-z-sticky) flex-none bg-surface-1">
      <div className="flex h-13 items-center gap-2.5 border-b border-hairline px-(--j-gutter-phone) md:h-16 md:gap-8 md:px-(--j-gutter-laptop)">
        <div className="flex flex-none items-center gap-2.5">
          <Link
            href={owner ? "/admin" : "/"}
            className="flex h-11 items-center gap-2.5 rounded-sm"
          >
            <Image
              src="/logo-mark.png"
              alt={t("app.name")}
              width={40}
              height={36}
              priority
              className="h-[31px] w-[34px] rounded-sm md:h-9 md:w-10"
            />
            <span
              aria-hidden="true"
              className="font-display text-[22px] leading-none font-black md:text-[26px]"
            >
              {t.rich("shell.wordmark", {
                accent: (chunks) => (
                  <span className="text-danger">{chunks}</span>
                ),
              })}
            </span>
          </Link>
          {owner ? (
            <span className="inline-flex h-6 items-center rounded-full border border-edge px-2 text-xs font-semibold text-text">
              {t("shell.owner.tag")}
            </span>
          ) : undefined}
        </div>
        {children ?? (
          <TopNav
            set={look}
            counts={navCounts}
            className={cn("hidden", owner ? "md:block lg:hidden" : "md:block")}
          />
        )}
        <div className="ml-auto flex items-center gap-2 md:gap-6">
          {owner ? (
            <Link
              href="/"
              className={cn(
                VIEW_AS_PLAYER_LINK,
                // A player finds it in the account menu under 1024.
                viewer.kind !== "player"
                  ? "hidden md:inline-flex"
                  : "hidden lg:inline-flex",
              )}
            >
              {t("shell.owner.viewAsPlayer")}
            </Link>
          ) : undefined}
          {bell}
          <AccountMenu viewer={viewer} look={look} />
        </div>
      </div>
      {owner && children === undefined ? (
        <div className="flex h-[45px] items-center gap-6 border-b border-hairline px-(--j-gutter-phone) md:hidden">
          {/* Five links can be wider than a phone: the row scrolls, never the page. */}
          <TopNav
            set="owner"
            counts={navCounts}
            className="relative min-w-0 overflow-x-auto"
          />
          {viewer.kind !== "player" ? (
            // A visitor has no account menu, so View as player sits here.
            <Link href="/" className={cn(VIEW_AS_PLAYER_LINK, "ml-auto")}>
              {t("shell.owner.viewAsPlayer")}
            </Link>
          ) : undefined}
        </div>
      ) : undefined}
    </header>
  );
}
