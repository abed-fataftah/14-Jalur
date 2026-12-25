"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Share2Icon } from "lucide-react";
import { cn } from "cn";
import { Pitch } from "@/components/pitch/pitch";
import { PlayerCard } from "@/components/pitch/player-card";
import { StatusChip } from "@/components/status-chip";
import { Button } from "@/components/ui/button";
import type { BookingGameView } from "@/features/games/queries";
import { signInPath, withSpot } from "@/lib/auth/safe-next";
import type { ActionResult } from "@/lib/errors";
import type { PitchSpot } from "@/lib/pitch/types";
import { trackEvent } from "@/lib/track";
import { bookSpot, type BookingSaved } from "../actions";
import { PlayerList } from "./player-list";

/** One booking try. Retry sends the same request id (AC-8). */
type Attempt = {
  readonly requestId: string;
  /** Undefined: "Book a spot", Postgres picks (AC-3). */
  readonly slotNo: number | undefined;
  readonly status: "saving" | "failed";
};

type GameBookingProps = {
  readonly game: BookingGameView;
  /** The title block, number tiles and formation lines, drawn on the server. */
  readonly intro: ReactNode;
};

/**
 * The booking part of the game page (spec 0006; pages/game.md): the pitch,
 * the action bar, your card and the player list. Every write carries a
 * request id made at the gesture, and success shows only after the server
 * returns saved (AC-2, AC-8, AC-9).
 */
export function GameBooking({ game, intro }: GameBookingProps) {
  const t = useTranslations();
  const router = useRouter();
  const [selected, setSelected] = useState<number | undefined>(undefined);
  const [attempt, setAttempt] = useState<Attempt | undefined>(undefined);
  const [sweepSlot, setSweepSlot] = useState<number | undefined>(undefined);
  const [announcement, setAnnouncement] = useState("");
  const [, startTransition] = useTransition();

  const viewer = game.viewer;
  const booked = game.myBooking;
  const cancelled = game.status === "cancelled";
  const bookable = game.status === "open" && !game.started;
  const canBook = bookable && booked === undefined;
  const saving = attempt?.status === "saving";
  const full = game.spotsLeft === 0;
  const signInHref = (slotNo: number | undefined) =>
    signInPath(
      withSpot(
        `/g/${game.id}`,
        slotNo === undefined ? undefined : String(slotNo),
      ),
    );

  const say = (message: string) => setAnnouncement(message);

  const settle = (
    next: Attempt,
    result: ActionResult<BookingSaved> | undefined,
  ) => {
    if (result === undefined || (!result.ok && result.error === "unknown")) {
      setAttempt({ ...next, status: "failed" });
      say(t("game.notSaved"));
      return;
    }
    setAttempt(undefined);
    if (result.ok) {
      setSelected(undefined);
      setSweepSlot(result.data.slotNo);
      say(t("game.saved"));
      return;
    }
    if (result.error === "not_signed_in") {
      router.push(signInHref(next.slotNo));
      return;
    }
    const message =
      result.error === "spot_taken"
        ? t("game.spotTaken")
        : t(result.messageKey);
    setSelected(undefined);
    toast.error(message);
    say(message);
    router.refresh();
  };

  const send = (next: Attempt) => {
    setAttempt(next);
    setSweepSlot(undefined);
    say(t("game.saving"));
    startTransition(async () => {
      const result = await bookSpot({
        requestId: next.requestId,
        gameId: game.id,
        slotNo: next.slotNo,
      }).catch(() => undefined);
      settle(next, result);
    });
  };

  /** A new gesture: a fresh request id (AC-8). */
  const book = (slotNo: number | undefined) => {
    if (viewer === undefined) {
      router.push(signInHref(slotNo));
      return;
    }
    if (saving) {
      return;
    }
    trackEvent("booking_started");
    send({ requestId: crypto.randomUUID(), slotNo, status: "saving" });
  };

  const retry = () => {
    if (attempt !== undefined) {
      send({ ...attempt, status: "saving" });
    }
  };

  const pickSpot = (slotNo: number) => {
    if (viewer === undefined) {
      router.push(signInHref(slotNo));
      return;
    }
    if (saving) {
      return;
    }
    setAttempt(undefined);
    setSelected((current) => (current === slotNo ? undefined : slotNo));
  };

  const share = async () => {
    const url = window.location.href.split("?")[0] ?? window.location.href;
    if (typeof navigator.share === "function") {
      await navigator.share({ title: game.name, url }).catch(() => undefined);
      return;
    }
    await navigator.clipboard.writeText(url).then(
      () => toast(t("game.linkCopied")),
      () => undefined,
    );
  };

  // The card shown on the pitch while a chosen spot saves or failed.
  const tryingSlot =
    attempt !== undefined && attempt.slotNo !== undefined
      ? attempt.slotNo
      : undefined;
  const spots: readonly PitchSpot[] = game.spots.map((spot): PitchSpot => {
    if (
      tryingSlot === spot.slotNo &&
      !spot.taken &&
      viewer !== undefined &&
      attempt !== undefined
    ) {
      return {
        slotNo: spot.slotNo,
        role: spot.role,
        status: "taken",
        player: {
          name: viewer.displayName,
          photoUrl: undefined,
          state: attempt.status === "saving" ? "pending" : "failed",
        },
      };
    }
    if (spot.player !== undefined) {
      return {
        slotNo: spot.slotNo,
        role: spot.role,
        status: "taken",
        player: {
          name: spot.player.name,
          photoUrl: undefined,
          state: spot.player.isYou ? "yours" : "default",
          sweep: spot.player.isYou && sweepSlot === spot.slotNo,
        },
      };
    }
    return {
      slotNo: spot.slotNo,
      role: spot.role,
      status: spot.taken ? "taken" : "open",
      player: undefined,
    };
  });

  const ownRole =
    viewer === undefined || viewer.favouritePosition === "any"
      ? undefined
      : viewer.favouritePosition;

  const actions = (
    <BookingActions
      booked={booked !== undefined}
      cancelled={cancelled}
      bookable={bookable}
      full={full}
      selected={selected}
      attempt={attempt}
      onBook={() => book(selected)}
      onRetry={retry}
      onShare={share}
    />
  );

  return (
    <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[280px_minmax(0,1fr)] lg:items-start lg:gap-8 xl:grid-cols-[280px_minmax(0,1fr)_300px] xl:gap-6">
      <div className="flex flex-col gap-5 lg:col-start-1 lg:row-start-1">
        {intro}
        <div className="hidden lg:flex lg:flex-col lg:gap-3">{actions}</div>
      </div>

      <div className="flex min-w-0 flex-col gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1 xl:row-span-1">
        <div className={cn("min-w-0", cancelled && "opacity-40")}>
          <Pitch
            mode="two-sides"
            tilted
            skin="gold"
            formation={game.formation}
            playersPerSide={game.playersPerSide}
            positionsMatter={game.positionsMatter}
            spots={spots}
            selectedSlotNo={selected}
            onPickSpot={canBook ? pickSpot : undefined}
            onPickCard={undefined}
          />
        </div>

        {canBook && viewer !== undefined ? (
          // Your card waits in the dock until it is on the pitch (phone and tablet).
          <div className="flex items-center gap-4 rounded-md bg-surface-1 p-3 lg:hidden">
            <PlayerCard
              skin="gold"
              size="compact"
              state={
                attempt?.slotNo === undefined && attempt !== undefined
                  ? attempt.status === "saving"
                    ? "pending"
                    : "failed"
                  : "default"
              }
              name={viewer.displayName}
              spotRole={ownRole}
              photoUrl={undefined}
              gamesPlayed={undefined}
              onSelect={undefined}
            />
            <p className="text-text-muted type-small">{t("game.tapToBook")}</p>
          </div>
        ) : undefined}

        <div className="sticky bottom-[calc(var(--shell-bottom)+var(--j-space-2))] z-(--j-z-sticky) flex flex-col gap-3 rounded-md bg-surface-2 p-3 md:static lg:hidden">
          {actions}
        </div>
      </div>

      <aside className="flex flex-col gap-6 lg:col-start-1 lg:row-start-2 xl:col-start-3 xl:row-start-1">
        {viewer !== undefined ? (
          <section
            aria-labelledby="your-card-heading"
            className="hidden flex-col items-start gap-3 lg:flex"
          >
            <h2 id="your-card-heading" className="type-h3">
              {t("game.yourCard")}
            </h2>
            <PlayerCard
              skin="gold"
              size="full"
              state={booked === undefined ? "default" : "yours"}
              name={viewer.displayName}
              spotRole={ownRole}
              photoUrl={undefined}
              gamesPlayed={undefined}
              onSelect={undefined}
            />
            {booked === undefined && canBook ? (
              <p className="text-text-muted type-small">
                {t("game.tapToBook")}
              </p>
            ) : undefined}
          </section>
        ) : undefined}
        <PlayerList
          bookedCount={game.bookedCount}
          playerLimit={game.playerLimit}
          positionsMatter={game.positionsMatter}
          namesShown={game.namesShown}
          playing={game.playing}
        />
      </aside>

      <p aria-live="polite" className="sr-only" data-testid="booking-live">
        {announcement}
      </p>
    </div>
  );
}

type BookingActionsProps = {
  readonly booked: boolean;
  readonly cancelled: boolean;
  readonly bookable: boolean;
  readonly full: boolean;
  readonly selected: number | undefined;
  readonly attempt: Attempt | undefined;
  readonly onBook: () => void;
  readonly onRetry: () => void;
  readonly onShare: () => void;
};

/** The primary and secondary actions for the state the game and the caller are in. */
function BookingActions({
  booked,
  cancelled,
  bookable,
  full,
  selected,
  attempt,
  onBook,
  onRetry,
  onShare,
}: BookingActionsProps) {
  const t = useTranslations("game");
  const saving = attempt?.status === "saving";

  const shareButton = (
    <Button type="button" variant="secondary" size="dense" onClick={onShare}>
      <Share2Icon aria-hidden="true" />
      <span className="md:hidden">{t("shareShort")}</span>
      <span className="hidden md:inline">{t("share")}</span>
    </Button>
  );

  if (booked) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <span className="step-in">
          <StatusChip kind="in" />
        </span>
        {cancelled ? (
          <p className="w-full text-text-muted type-small">{t("readOnlyIn")}</p>
        ) : undefined}
        {shareButton}
      </div>
    );
  }

  if (cancelled || !bookable) {
    return <div className="flex flex-wrap gap-3">{shareButton}</div>;
  }

  return (
    <div className="flex flex-col gap-3">
      {attempt?.status === "failed" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-danger">{t("notSaved")}</p>
          <Button type="button" variant="secondary" onClick={onRetry}>
            {t("retry")}
          </Button>
        </div>
      ) : undefined}
      {saving ? <p className="text-text-muted">{t("saving")}</p> : undefined}
      <div className="flex flex-wrap items-center gap-3">
        {full && selected === undefined ? (
          <Button type="button" disabled>
            {t("fullButton")}
          </Button>
        ) : (
          <Button
            type="button"
            onClick={onBook}
            disabled={saving}
            aria-disabled={saving}
          >
            {selected === undefined ? t("book") : t("bookThis")}
          </Button>
        )}
        {shareButton}
      </div>
    </div>
  );
}
