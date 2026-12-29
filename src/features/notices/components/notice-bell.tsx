import Link from "next/link";
import { BellIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { PersonLiveLazy } from "./person-live-lazy";

type NoticeBellProps = {
  readonly personId: string;
  readonly unread: number;
};

/**
 * The count drawn on the bell. The label says this same text, so a speech
 * user can say what they see ("99+"), as WCAG 2.5.3 asks. Pure.
 */
export function bellCount(unread: number): string | undefined {
  if (unread <= 0) {
    return undefined;
  }
  return unread > 99 ? "99+" : String(unread);
}

/**
 * The bell in the player top bar (spec 0009, AC-16): a link to /notices
 * with the unread count. Drawn on the server; only the live signal that
 * reads the count again loads in the browser, and only for a player.
 */
export function NoticeBell({ personId, unread }: NoticeBellProps) {
  const t = useTranslations("notices");
  const count = bellCount(unread);

  return (
    <>
      <Link
        href="/notices"
        aria-label={t("bell", { count: unread, shown: count ?? "" })}
        className="relative inline-flex size-11 items-center justify-center rounded-md text-text transition-colors duration-(--dur-fast-2) ease-(--ease-standard) hover:bg-surface-2 hover:text-highlight"
      >
        <BellIcon aria-hidden="true" className="size-6" />
        {count === undefined ? undefined : (
          <span
            aria-hidden="true"
            className="absolute top-0.5 right-0 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-highlight px-1 text-[12px] leading-none font-bold text-on-highlight tabular-nums ring-2 ring-surface-1"
          >
            {count}
          </span>
        )}
      </Link>
      <PersonLiveLazy personId={personId} />
    </>
  );
}
