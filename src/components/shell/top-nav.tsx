"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import { NavCount } from "./nav-count";
import {
  isCurrentPath,
  linksFor,
  type NavCounts,
  type NavSet,
} from "./nav-links";

type TopNavProps = {
  readonly set: NavSet;
  /** Tailwind classes that say at which widths the links show. */
  readonly className?: string;
  /** Counts on the links, such as failed messages. */
  readonly counts?: NavCounts;
};

/** The shell links as a row in the top bar. The current one is underlined in yellow. */
export function TopNav({ set, className, counts }: TopNavProps) {
  const t = useTranslations("shell");
  const pathname = usePathname();
  const links = linksFor(set);

  return (
    <nav aria-label={t("nav.label")} className={cn("h-full", className)}>
      <ul className="flex h-full items-stretch gap-7">
        {links.map((link) => {
          const current = isCurrentPath(pathname, link.href);
          return (
            <li key={link.href} className="flex">
              <Link
                href={link.href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "flex min-w-11 items-center justify-center border-y-2 border-transparent text-[15px] transition-colors duration-(--dur-fast-2) ease-(--ease-standard) hover:text-highlight",
                  current
                    ? "border-b-highlight font-semibold text-text"
                    : "font-medium text-text-muted",
                )}
              >
                {t(link.labelKey)}
                <NavCount link={link} counts={counts} />
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
