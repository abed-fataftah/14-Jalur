"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import { isCurrentPath, OWNER_LINKS } from "./nav-links";

/** The owner's sidebar from 1024 wide, 220 wide: Games and New game. */
export function OwnerSidebar() {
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
