import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
  BanknoteIcon,
  BellIcon,
  CalendarClockIcon,
  MessageCircleIcon,
  UserCheckIcon,
} from "lucide-react";
import { NoticeList } from "@/features/notices/components/notice-list";
import { NoticeSwitches } from "@/features/notices/components/notice-switches";
import { listMyNotices, noticeSwitches } from "@/features/notices/queries";
import { getCaller } from "@/lib/auth/caller";
import { signInPath } from "@/lib/auth/safe-next";
import { getClubSettings } from "@/lib/club";

const ABOUT = [
  { key: "bookings", Icon: UserCheckIcon },
  { key: "games", Icon: CalendarClockIcon },
  { key: "payments", Icon: BanknoteIcon },
] as const;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("notices");
  return { title: t("title"), robots: { index: false, follow: false } };
}

// Notices (spec 0009, AC-16): the caller's notices, newest first, each a
// sentence that links to its game or pay screen, and the two notice
// switches (AC-17).
export default async function NoticesPage() {
  const caller = await getCaller();
  if (caller.kind !== "person") {
    redirect(signInPath("/notices"));
  }
  const [first, switches, t, { currency, timeZone }] = await Promise.all([
    listMyNotices(caller, undefined),
    noticeSwitches(caller),
    getTranslations("notices"),
    getClubSettings(),
  ]);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-10">
      <header className="flex flex-col gap-2 lg:col-span-2">
        <h1 className="type-title md:type-display">{t("title")}</h1>
        <p className="text-text-muted">{t("intro")}</p>
      </header>

      {first.items.length === 0 ? (
        <section className="flex flex-col items-start gap-4 rounded-lg border border-hairline bg-surface-1 p-6 md:p-8">
          <span className="inline-flex size-12 items-center justify-center rounded-full bg-surface-2 text-highlight">
            <BellIcon aria-hidden="true" className="size-6" />
          </span>
          <p className="text-text">{t("empty")}</p>
          <Link
            href="/"
            className="inline-flex h-12 items-center rounded-md bg-action px-5 type-button text-(--j-on-action) transition-colors duration-(--dur-fast-2) ease-(--ease-standard) hover:bg-action-hover"
          >
            {t("emptyAction")}
          </Link>
        </section>
      ) : (
        <NoticeList first={first} timeZone={timeZone} currency={currency} />
      )}

      <div className="flex flex-col gap-6 self-start">
        {switches === undefined ? undefined : (
          <NoticeSwitches initial={switches} />
        )}
        <aside
          aria-labelledby="notices-about"
          className="flex flex-col gap-4 rounded-lg border border-hairline bg-surface-1 p-5 md:p-6"
        >
          <h2 id="notices-about" className="type-h3">
            {t("about.title")}
          </h2>
          <ul className="flex flex-col gap-3">
            {ABOUT.map(({ key, Icon }) => (
              <li key={key} className="flex items-start gap-3">
                <Icon
                  aria-hidden="true"
                  className="mt-0.5 size-5 flex-none text-highlight"
                />
                <span className="text-text type-small">
                  {t(`about.items.${key}`)}
                </span>
              </li>
            ))}
          </ul>
          <p className="flex items-start gap-3 border-t border-hairline pt-4 text-text-muted type-small">
            <MessageCircleIcon
              aria-hidden="true"
              className="mt-0.5 size-5 flex-none"
            />
            {t("about.whatsapp")}
          </p>
        </aside>
      </div>
    </div>
  );
}
