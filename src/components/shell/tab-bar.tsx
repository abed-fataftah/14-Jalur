"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import { isCurrentPath, PLAYER_LINKS } from "./nav-links";

/** The bottom tab bar under 768: Games and Me. From 768 the top bar holds them. */
export function TabBar() {
  const t = useTranslations("shell");
  const pathname = usePathname();

  return (
    <nav
      aria-label={t("nav.label")}
      className="fixed inset-x-0 bottom-0 z-(--j-z-sticky) h-[calc(60px+env(safe-area-inset-bottom))] border-t border-hairline bg-surface-1 pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="grid h-full grid-cols-2">
        {PLAYER_LINKS.map((link) => {
          const current = isCurrentPath(pathname, link.href);
          const Icon = link.icon;
          return (
            <li key={link.href} className="flex">
              <Link
                href={link.href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "flex flex-1 flex-col items-center justify-center gap-1 text-[13px] transition-colors duration-(--dur-fast-2) ease-(--ease-standard)",
                  current
                    ? "font-semibold text-highlight"
                    : "font-medium text-text-muted hover:text-text",
                )}
              >
                <Icon aria-hidden="true" className="size-[22px]" />
                {t(link.labelKey)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
