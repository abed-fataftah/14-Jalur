"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import { NavCount } from "./nav-count";
import { isCurrentPath, OWNER_LINKS, type NavCounts } from "./nav-links";

type OwnerSidebarProps = {
  /** Counts on the links, such as failed messages. */
  readonly counts?: NavCounts;
};

/** The owner's sidebar from 1024 wide, 220 wide, with the owner links. */
export function OwnerSidebar({ counts }: OwnerSidebarProps) {
  const t = useTranslations("shell");
  const pathname = usePathname();

  return (
    <nav
      aria-label={t("nav.label")}
      className="sticky top-16 hidden h-[calc(100dvh-4rem)] w-[220px] flex-none flex-col gap-1 border-r border-hairline px-3 py-5 lg:flex"
    >
      <ul className="flex flex-col gap-1">
        {OWNER_LINKS.map((link) => {
          const current = isCurrentPath(pathname, link.href);
          return (
            <li key={link.href}>
              <Link
                href={link.href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "flex h-11 items-center rounded-sm px-3 text-[15px] transition-colors duration-(--dur-fast-2) ease-(--ease-standard)",
                  current
                    ? "bg-surface-2 font-semibold text-text shadow-[inset_3px_0_0_var(--j-highlight)]"
                    : "font-medium text-text-muted hover:bg-surface-2 hover:text-text",
                )}
              >
                {t(link.labelKey)}
                <NavCount link={link} counts={counts} />
              </Link>
            </li>
          );
        })}
      </ul>
      <p className="px-3 pt-4 text-text-muted type-caption">
        {t("owner.later")}
      </p>
    </nav>
  );
}
