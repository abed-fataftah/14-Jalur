import type { Ref } from "react";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import type { WaitlistView } from "../queries";

type WaitlistPanelProps = {
  readonly waitlist: WaitlistView;
  /** Names go to active members of the club; everyone else sees the count. */
  readonly namesShown: boolean;
  /** What the caller owes, formatted, when an old unpaid game stops them. */
  readonly owed: string | undefined;
  /** Their card is held over the panel, or the keyboard step is on it. */
  readonly aimed: boolean;
  readonly busy: boolean;
  /** For the drop target: the panel's rectangle on the screen. */
  readonly panelRef: Ref<HTMLElement>;
  readonly onJoin: () => void;
  readonly onLeave: () => void;
};

/** True when the panel has something to say to this caller (spec 0010, Screens). Pure. */
export function waitlistShown(waitlist: WaitlistView, full: boolean): boolean {
  const reason = waitlist.cannotJoinReason;
  return (
    waitlist.count > 0 ||
    waitlist.canJoin ||
    (full && reason !== undefined && reason !== "spot_free")
  );
}

/**
 * The waitlist under the pitch (spec 0010, AC-27): how many wait, the names
 * in order for members, the caller's own number, and Join or Leave. It is
 * also a place to drop your card when no spot is free. A player who can't
 * join reads why.
 */
export function WaitlistPanel({
  waitlist,
  namesShown,
  owed,
  aimed,
  busy,
  panelRef,
  onJoin,
  onLeave,
}: WaitlistPanelProps) {
  const t = useTranslations("waitlist");
  const { count, entries, myRank, canJoin, cannotJoinReason, offer } = waitlist;

  return (
    <section
      ref={panelRef}
      aria-labelledby="waitlist-heading"
      data-testid="waitlist-panel"
      className={cn(
        "flex flex-col gap-3 rounded-lg border bg-surface-1 p-4 transition-colors duration-(--dur-fast-2) ease-(--ease-standard)",
        aimed ? "border-highlight bg-surface-2" : "border-hairline",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="waitlist-heading" className="type-h3">
          {t("title")}
        </h2>
        <span className="text-text-muted tabular-nums type-small">
          {t("count", { n: count })}
        </span>
      </div>

      {myRank === undefined ? undefined : (
        <p className="font-semibold text-highlight tabular-nums">
          {t("yourNumber", { rank: myRank })}
        </p>
      )}
      {myRank !== undefined && offer === undefined ? (
        <p className="text-text-muted type-small">{t("whatHappens")}</p>
      ) : canJoin ? (
        <p className="text-text-muted type-small">{t("joinHelp")}</p>
      ) : undefined}

      {namesShown && entries.length > 0 ? (
        <ol className="flex flex-col gap-1">
          {entries.map((entry) => (
            <li
              key={entry.rank}
              className={cn(
                "flex min-h-10 items-center gap-3 rounded-sm px-2 py-1",
                entry.isYou && "border border-(--j-kit-white) bg-surface-2",
              )}
            >
              <Badge variant="neutral" className="min-w-8 tabular-nums">
                {entry.rank}
              </Badge>
              <span className="min-w-0 flex-1 truncate font-semibold">
                {entry.isYou ? t("you", { name: entry.name }) : entry.name}
              </span>
            </li>
          ))}
        </ol>
      ) : undefined}

      {canJoin ? (
        <Button
          type="button"
          variant="secondary"
          className="self-start"
          disabled={busy}
          onClick={onJoin}
        >
          {t("join")}
        </Button>
      ) : undefined}
      {myRank !== undefined && offer === undefined ? (
        <Button
          type="button"
          variant="secondary"
          className="self-start"
          disabled={busy}
          onClick={onLeave}
        >
          {t("leave")}
        </Button>
      ) : undefined}

      {cannotJoinReason === "payment_overdue" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="font-semibold text-warning tabular-nums">
            {t("blocked.payment_overdue", { amount: owed ?? "" })}
          </p>
          <Link
            href="/pay"
            className={buttonVariants({ variant: "secondary" })}
          >
            {t("blocked.pay")}
          </Link>
        </div>
      ) : cannotJoinReason === "member_blocked" ||
        cannotJoinReason === "payer_not_a_member" ? (
        <p className="font-semibold text-warning">
          {t(`blocked.${cannotJoinReason}`)}
        </p>
      ) : undefined}
    </section>
  );
}
