"use client";

import { useTranslations } from "next-intl";
import { navCount, type NavCounts, type NavLink } from "./nav-links";

type NavCountProps = {
  readonly link: NavLink;
  readonly counts: NavCounts | undefined;
};

/**
 * The count on a shell link, such as failed messages (spec 0009, AC-21).
 * The number is drawn for the eye; a screen reader hears the words, so the
 * link reads "Messages, 2 failed".
 */
export function NavCount({ link, counts }: NavCountProps) {
  const t = useTranslations("shell");
  const count = navCount(counts, link);
  if (count === undefined || link.countKey === undefined) {
    return undefined;
  }
  // The words say what the eye sees, so the name holds "99+" (WCAG 2.5.3).
  const shown = count > 99 ? "99+" : String(count);
  return (
    <>
      <span
        aria-hidden="true"
        className="ml-2 inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-danger bg-surface-2 px-1.5 text-[12px] leading-none font-bold text-danger tabular-nums"
      >
        {shown}
      </span>
      <span className="sr-only">{t(link.countKey, { count: shown })}</span>
    </>
  );
}
