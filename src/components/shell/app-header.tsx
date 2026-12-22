import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import type { Viewer } from "@/lib/auth/viewer";
import { AccountMenu } from "./account-menu";
import { TopNav } from "./top-nav";

type AppHeaderProps = {
  readonly viewer: Viewer;
  readonly look: "player" | "owner";
  /** Replaces the middle of the bar, so a page can show its own phone top bar later. */
  readonly children?: ReactNode;
};

/** The sticky top bar: logo and wordmark, the shell links, and the account control. */
export function AppHeader({ viewer, look, children }: AppHeaderProps) {
  const t = useTranslations();

  return (
    <header className="sticky top-0 z-(--j-z-sticky) flex h-13 flex-none items-center gap-2.5 border-b border-hairline bg-surface-1 px-(--j-gutter-phone) md:h-16 md:gap-8 md:px-(--j-gutter-laptop)">
      <Link
        href={look === "owner" ? "/admin" : "/"}
        className="flex h-11 flex-none items-center gap-2.5 rounded-sm"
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
            accent: (chunks) => <span className="text-danger">{chunks}</span>,
          })}
        </span>
      </Link>
      {children ?? (
        <TopNav
          set={look}
          className={cn(
            "ml-4 hidden",
            look === "owner" ? "md:block lg:hidden" : "md:block",
          )}
        />
      )}
      <div className="ml-auto flex items-center gap-3">
        <AccountMenu viewer={viewer} />
      </div>
    </header>
  );
}
