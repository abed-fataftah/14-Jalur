"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { motion, useReducedMotion } from "motion/react";
import { toast } from "sonner";
import { Share2Icon, XIcon } from "lucide-react";
import { cn } from "cn";
import { Pitch } from "@/components/pitch/pitch";
import { PlayerCard } from "@/components/pitch/player-card";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { StatusChip } from "@/components/status-chip";
import { Button } from "@/components/ui/button";
import type { BookingGameView, GameSpot } from "@/features/games/queries";
import { signInPath, withSpot } from "@/lib/auth/safe-next";
import type { ActionResult } from "@/lib/errors";
import { tokenTween } from "@/lib/motion-tokens";
import {
  dropTarget,
  keeperHeld,
  keyboardSteps,
  type Point,
  type SpotCentre,
} from "@/lib/pitch/drag";
import type { PitchSpot, SpotRole } from "@/lib/pitch/types";
import { trackEvent } from "@/lib/track";
import { useMediaQuery } from "@/lib/use-media-query";
import { bookSpot, leaveGame, moveSpot } from "../actions";
import { ConfirmSheet } from "./confirm-sheet";
import { DraggableCard } from "./draggable-card";
import { PlayerList } from "./player-list";
import { useGameLive } from "./use-game-live";

/** One write the caller started. Retry sends the same request id (AC-8). */
type Attempt = {
  readonly kind: "book" | "move" | "leave";
  readonly requestId: string;
  /** The target spot. Undefined for "Book a spot" (AC-3) and for leave. */
  readonly slotNo: number | undefined;
  readonly status: "saving" | "failed";
};

/** The key your own card keeps while it moves, so it glides to the new spot. */
const OWN_CARD = "me";

type GameBookingProps = {
  readonly game: BookingGameView;
  /** The title block, number tiles and formation lines, drawn on the server. */
  readonly intro: ReactNode;
  /** When held keeper spots open, in club time. Undefined when none are held. */
  readonly keepersUntil: string | undefined;
  /** The spot a visitor picked before sign in, from the address (AC-10). */
  readonly returnSpot: number | undefined;
};

/**
 * The booking part of the game page (spec 0006; pages/game.md): the pitch,
 * your card, the actions and the player list, kept live. Every write carries
 * a request id made at the gesture, and success shows only after the server
 * returns saved (AC-2, AC-5, AC-6, AC-8, AC-9, AC-11, AC-18).
 */
export function GameBooking({
  game,
  intro,
  keepersUntil,
  returnSpot,
}: GameBookingProps) {
  const t = useTranslations();
  const router = useRouter();
  const live = useGameLive(game.id);
  const laptop = useMediaQuery("(min-width: 1024px)");
  const hintId = useId();
  const pitchRef = useRef<HTMLDivElement>(null);
  // Set when the card is picked up, so the first spot is said with it.
  const pickedUp = useRef(false);
  const [now] = useState(() => new Date());
  const [selected, setSelected] = useState<number | undefined>(undefined);
  const [aim, setAim] = useState<number | undefined>(undefined);
  const [attempt, setAttempt] = useState<Attempt | undefined>(undefined);
  const [moving, setMoving] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [viewedSlot, setViewedSlot] = useState<number | undefined>(undefined);
  const [sweepSlot, setSweepSlot] = useState<number | undefined>(undefined);
  const [announcement, setAnnouncement] = useState("");
  const [seen, setSeen] = useState({
    count: game.bookedCount,
    formation: game.formation,
    own: false,
  });
  const [, startTransition] = useTransition();

  const viewer = game.viewer;
  const booked = game.myBooking;
  const cancelled = game.status === "cancelled";
  const bookable = game.status === "open" && !game.started;
  const saving = attempt?.status === "saving";
  const full = game.spotsLeft === 0;
  const position: SpotRole | undefined = viewer?.favouritePosition;
  const ownRole = position === "any" ? undefined : position;

  // Fresh data after a live signal: say what changed, unless it was our own write.
  if (seen.count !== game.bookedCount || seen.formation !== game.formation) {
    const message =
      seen.formation !== game.formation
        ? t("game.formationChanged", { formation: game.formation })
        : seen.own
          ? undefined
          : t("game.othersBooked", { n: game.spotsLeft });
    setSeen({ count: game.bookedCount, formation: game.formation, own: false });
    if (message !== undefined) {
      setAnnouncement(message);
    }
  }

  const say = (message: string) => setAnnouncement(message);
  const signInHref = (slotNo: number | undefined) =>
    signInPath(
      withSpot(
        `/g/${game.id}`,
        slotNo === undefined ? undefined : String(slotNo),
      ),
    );

  /** A spot the caller may book or move into now. Postgres decides; this only draws. */
  const mayTake = (spot: GameSpot): boolean =>
    !spot.taken &&
    spot.slotNo !== booked?.slotNo &&
    !keeperHeld(now, game.keepersOpenAt, spot.role, position);
  const takeable = game.spots.filter(mayTake).map((spot) => spot.slotNo);

  const spotCentres = (): readonly SpotCentre[] => {
    const root = pitchRef.current;
    if (root === null) {
      return [];
    }
    return takeable.flatMap((slotNo) => {
      const item = root.querySelector(`li[data-slot-no="${slotNo}"]`);
      if (item === null) {
        return [];
      }
      const rect = item.getBoundingClientRect();
      return [
        {
          slotNo,
          centre: {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          },
        },
      ];
    });
  };
  const findTarget = (centre: Point) => dropTarget(centre, spotCentres());
  const targetCentre = (slotNo: number) =>
    spotCentres().find((spot) => spot.slotNo === slotNo)?.centre;
  const stepFrom = (
    slotNo: number | undefined,
    direction: "next" | "previous",
  ) => keyboardSteps(takeable, slotNo, direction, () => true);

  const settle = (next: Attempt, result: ActionResult<unknown> | undefined) => {
    if (result === undefined || (!result.ok && result.error === "unknown")) {
      setAttempt({ ...next, status: "failed" });
      say(t("game.notSaved"));
      return;
    }
    setAttempt(undefined);
    setMoving(false);
    setSelected(undefined);
    if (result.ok) {
      setSeen((current) => ({ ...current, own: true }));
      if (next.kind === "leave") {
        setLeaveOpen(false);
        say(t("game.left"));
        return;
      }
      const slotNo =
        typeof result.data === "object" &&
        result.data !== null &&
        "slotNo" in result.data
          ? Number(result.data.slotNo)
          : undefined;
      setSweepSlot(next.kind === "book" ? slotNo : undefined);
      say(next.kind === "book" ? t("game.saved") : t("game.moved"));
      return;
    }
    if (result.error === "not_signed_in") {
      router.push(signInHref(next.slotNo));
      return;
    }
    setLeaveOpen(false);
    const message =
      result.error === "spot_taken"
        ? t("game.spotTaken")
        : t(result.messageKey);
    toast.error(message);
    say(message);
    router.refresh();
  };

  const send = (next: Attempt) => {
    setAttempt(next);
    setSweepSlot(undefined);
    say(next.kind === "leave" ? t("game.leaving") : t("game.saving"));
    startTransition(async () => {
      const call =
        next.kind === "leave"
          ? leaveGame({ requestId: next.requestId, gameId: game.id })
          : next.kind === "move" && next.slotNo !== undefined
            ? moveSpot({
                requestId: next.requestId,
                gameId: game.id,
                slotNo: next.slotNo,
              })
            : bookSpot({
                requestId: next.requestId,
                gameId: game.id,
                slotNo: next.slotNo,
              });
      const result = await call.catch(() => undefined);
      settle(next, result);
    });
  };

  /** A new gesture always gets a fresh request id (AC-8). */
  const start = (kind: Attempt["kind"], slotNo: number | undefined) => {
    if (viewer === undefined) {
      router.push(signInHref(slotNo));
      return;
    }
    if (saving) {
      return;
    }
    if (kind === "book" && attempt === undefined) {
      trackEvent("booking_started");
    }
    send({ kind, requestId: crypto.randomUUID(), slotNo, status: "saving" });
  };

  const dropOn = (slotNo: number) => {
    if (booked === undefined) {
      start("book", slotNo);
    } else if (slotNo !== booked.slotNo) {
      start("move", slotNo);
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
    if (moving) {
      start("move", slotNo);
      return;
    }
    setAttempt(undefined);
    setSelected((current) => (current === slotNo ? undefined : slotNo));
  };

  const share = async () => {
    const url = `${window.location.origin}/g/${game.id}`;
    if (typeof navigator.share === "function") {
      await navigator.share({ title: game.name, url }).catch(() => undefined);
      return;
    }
    await navigator.clipboard.writeText(url).then(
      () => toast(t("game.linkCopied")),
      () => undefined,
    );
  };

  // What the pitch draws: the saved state, with your try on top of it.
  const trying =
    attempt !== undefined &&
    attempt.slotNo !== undefined &&
    attempt.kind !== "leave"
      ? attempt
      : undefined;
  const spots: readonly PitchSpot[] = game.spots.map((spot): PitchSpot => {
    if (trying?.slotNo === spot.slotNo && viewer !== undefined) {
      return {
        slotNo: spot.slotNo,
        role: spot.role,
        status: "taken",
        player: {
          name: viewer.displayName,
          photoUrl: undefined,
          state: trying.status === "saving" ? "pending" : "failed",
          key: OWN_CARD,
        },
      };
    }
    if (
      spot.player !== undefined &&
      !(spot.player.isYou && trying?.kind === "move")
    ) {
      const leaving = spot.player.isYou && attempt?.kind === "leave";
      return {
        slotNo: spot.slotNo,
        role: spot.role,
        status: "taken",
        player: {
          name: spot.player.name,
          photoUrl: undefined,
          state: spot.player.isYou
            ? leaving
              ? attempt.status === "saving"
                ? "pending"
                : "failed"
              : "yours"
            : "default",
          sweep: spot.player.isYou && sweepSlot === spot.slotNo,
          key: spot.player.isYou ? OWN_CARD : spot.player.bookingId,
        },
      };
    }
    const held =
      !spot.taken &&
      keepersUntil !== undefined &&
      keeperHeld(now, game.keepersOpenAt, spot.role, position);
    return {
      slotNo: spot.slotNo,
      role: spot.role,
      status: held
        ? "held"
        : spot.taken && !spot.player?.isYou
          ? "taken"
          : "open",
      player: undefined,
      heldUntil: held ? keepersUntil : undefined,
    };
  });

  // Back from sign in with a picked spot (AC-10): book it once with a fresh
  // request id, then take the spot out of the address so a reload never
  // books again. Nothing is sent when the caller already holds a booking.
  const returned = useRef(false);
  useEffect(() => {
    if (returnSpot === undefined || returned.current) {
      return;
    }
    returned.current = true;
    if (viewer !== undefined && booked === undefined && bookable) {
      queueMicrotask(() => start("book", returnSpot));
    }
    router.replace(`/g/${game.id}`, { scroll: false });
  });

  const canDrag = bookable && viewer !== undefined && viewer.active && !saving;
  const ownCardLabel =
    viewer === undefined
      ? ""
      : t("card.yours", {
          label:
            ownRole === undefined
              ? viewer.displayName
              : t("card.withRole", {
                  shown: t("card.nameTag", {
                    name: viewer.displayName,
                    short: t(`role.short.${ownRole}`),
                  }),
                  position: t(`role.${ownRole}`),
                }),
        });

  const roleOf = (slotNo: number): SpotRole =>
    game.spots.find((spot) => spot.slotNo === slotNo)?.role ?? "any";

  const draggable = (card: ReactNode, ghostSize: "compact" | "full") =>
    viewer === undefined ? (
      card
    ) : (
      <DraggableCard
        ghost={
          <PlayerCard
            skin="gold"
            size={ghostSize}
            state="lifted"
            name={viewer.displayName}
            spotRole={ownRole}
            photoUrl={undefined}
            gamesPlayed={undefined}
            onSelect={undefined}
          />
        }
        label={ownCardLabel}
        describedBy={hintId}
        disabled={!canDrag}
        findTarget={findTarget}
        targetCentre={targetCentre}
        stepFrom={stepFrom}
        onStart={() => {
          if (booked === undefined) {
            trackEvent("booking_started");
          }
          setSelected(undefined);
          pickedUp.current = true;
          say(t("game.pickedUp"));
        }}
        onAim={(slotNo) => {
          if (slotNo === aim) {
            return;
          }
          setAim(slotNo);
          if (slotNo !== undefined) {
            const where = t("game.aimAt", {
              slot: slotNo,
              spot: t(`role.${roleOf(slotNo)}`),
            });
            say(pickedUp.current ? `${t("game.pickedUp")} ${where}` : where);
          }
          pickedUp.current = false;
        }}
        onDrop={dropOn}
        onDropOutside={() => say(t("game.droppedOutside"))}
        onCancel={() => say(t("game.dropCancelled"))}
        onTap={
          booked === undefined ? undefined : () => setViewedSlot(booked.slotNo)
        }
      >
        {card}
      </DraggableCard>
    );

  const viewed =
    viewedSlot === undefined
      ? undefined
      : game.spots.find((spot) => spot.slotNo === viewedSlot)?.player;

  const actions = (
    <BookingActions
      booked={booked !== undefined}
      cancelled={cancelled}
      bookable={bookable}
      full={full}
      selected={selected}
      attempt={attempt}
      moving={moving}
      onBook={() => start("book", selected)}
      onRetry={() => {
        if (attempt !== undefined) {
          send({ ...attempt, status: "saving" });
        }
      }}
      onMove={() => {
        setMoving(true);
        setViewedSlot(undefined);
        say(t("game.moveHint"));
      }}
      onKeep={() => setMoving(false)}
      onLeave={() => setLeaveOpen(true)}
      onShare={share}
    />
  );

  const fullCard =
    viewed === undefined || viewedSlot === undefined ? undefined : (
      <FullCardView
        name={viewed.name}
        role={game.positionsMatter ? roleOf(viewedSlot) : "any"}
        isYou={viewed.isYou}
        canChange={viewed.isYou && bookable && !saving}
        onMove={() => {
          setViewedSlot(undefined);
          setMoving(true);
          say(t("game.moveHint"));
        }}
        onLeave={() => {
          setViewedSlot(undefined);
          setLeaveOpen(true);
        }}
      />
    );

  return (
    <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[280px_minmax(0,1fr)] lg:items-start lg:gap-8 xl:grid-cols-[280px_minmax(0,1fr)_300px] xl:gap-6">
      <div className="flex flex-col gap-5 lg:col-start-1 lg:row-start-1">
        {intro}
        <div className="hidden lg:flex lg:flex-col lg:gap-3">{actions}</div>
      </div>

      <div className="flex min-w-0 flex-col gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1 xl:row-span-1">
        <LiveDot state={live} />
        <div
          ref={pitchRef}
          className={cn("min-w-0", cancelled && "opacity-40")}
        >
          <Pitch
            mode="two-sides"
            tilted
            skin="gold"
            formation={game.formation}
            playersPerSide={game.playersPerSide}
            positionsMatter={game.positionsMatter}
            spots={spots}
            selectedSlotNo={aim ?? selected}
            onPickSpot={
              bookable && (booked === undefined || moving)
                ? pickSpot
                : undefined
            }
            onPickCard={game.namesShown ? setViewedSlot : undefined}
            renderCard={(spot, card) =>
              spot.player?.key === OWN_CARD && spot.player.state === "yours"
                ? draggable(card, "compact")
                : card
            }
          />
        </div>

        {bookable && booked === undefined && viewer !== undefined ? (
          // Your card waits in the dock until it is on the pitch (phone and tablet).
          <div className="flex items-center gap-4 rounded-md bg-surface-1 p-3 lg:hidden">
            {draggable(
              <PlayerCard
                skin="gold"
                size="compact"
                state={
                  attempt !== undefined && attempt.slotNo === undefined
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
              />,
              "compact",
            )}
            <p className="text-text-muted type-small">{t("game.dragMe")}</p>
          </div>
        ) : undefined}

        <div className="sticky bottom-[calc(var(--shell-bottom)+var(--j-space-2))] z-(--j-z-sticky) flex flex-col gap-3 rounded-md bg-surface-2 p-3 md:static lg:hidden">
          {actions}
        </div>
      </div>

      <aside className="flex flex-col gap-6 lg:col-start-1 lg:row-start-2 xl:col-start-3 xl:row-start-1">
        {laptop && fullCard !== undefined ? (
          <section
            aria-labelledby="viewed-card-heading"
            className="flex flex-col items-start gap-3"
          >
            <div className="flex w-full items-center justify-between gap-2">
              <h2 id="viewed-card-heading" className="type-h3">
                {viewed?.isYou === true
                  ? t("game.yourCard")
                  : t("game.playerCard", { name: viewed?.name ?? "" })}
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("game.close")}
                onClick={() => setViewedSlot(undefined)}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </div>
            {fullCard}
          </section>
        ) : viewer !== undefined ? (
          <section
            aria-labelledby="your-card-heading"
            className="hidden flex-col items-start gap-3 lg:flex"
          >
            <h2 id="your-card-heading" className="type-h3">
              {t("game.yourCard")}
            </h2>
            {draggable(
              <PlayerCard
                skin="gold"
                size="full"
                state={booked === undefined ? "default" : "yours"}
                name={viewer.displayName}
                spotRole={ownRole}
                photoUrl={undefined}
                gamesPlayed={undefined}
                onSelect={undefined}
              />,
              "compact",
            )}
            {bookable && canDrag ? (
              <p className="text-text-muted type-small">
                {booked === undefined ? t("game.dragMe") : t("game.dragToMove")}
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

      {!laptop && fullCard !== undefined ? (
        <ResponsiveSheet
          open
          onOpenChange={(open) => {
            if (!open) {
              setViewedSlot(undefined);
            }
          }}
          title={
            viewed?.isYou === true
              ? t("game.yourCard")
              : t("game.playerCard", { name: viewed?.name ?? "" })
          }
        >
          {fullCard}
        </ResponsiveSheet>
      ) : undefined}

      <ConfirmSheet
        open={leaveOpen}
        onOpenChange={setLeaveOpen}
        title={t("game.leaveConfirmTitle")}
        body={t("game.leaveConfirmBody")}
        safeLabel={t("game.leaveCancel")}
        confirmLabel={t("game.leaveConfirm")}
        onConfirm={() => start("leave", undefined)}
        busy={attempt?.kind === "leave" && saving}
      />

      <p id={hintId} className="sr-only">
        {t("game.cardHint")}
      </p>
      <p aria-live="polite" className="sr-only" data-testid="booking-live">
        {announcement}
      </p>
    </div>
  );
}

/** "Live", or "Reconnecting…" in the warning colour while the channel is down. */
function LiveDot({ state }: { readonly state: "live" | "reconnecting" }) {
  const t = useTranslations("game");
  return (
    <p
      className={cn(
        "flex items-center gap-2 self-end type-small",
        state === "live" ? "text-text-muted" : "text-warning",
      )}
      data-testid="live-dot"
      data-state={state}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-2 rounded-full",
          state === "live" ? "bg-success" : "bg-warning",
        )}
      />
      {state === "live" ? t("live") : t("reconnecting")}
    </p>
  );
}

type FullCardViewProps = {
  readonly name: string;
  readonly role: SpotRole;
  readonly isYou: boolean;
  readonly canChange: boolean;
  readonly onMove: () => void;
  readonly onLeave: () => void;
};

/** A player's full card (laptop panel, phone sheet). Your own also offers Move and Leave. */
function FullCardView({
  name,
  role,
  isYou,
  canChange,
  onMove,
  onLeave,
}: FullCardViewProps) {
  const t = useTranslations("game");
  const reduceMotion = useReducedMotion() === true;
  return (
    <div className="flex flex-col items-center gap-4 lg:items-start">
      <motion.div
        initial={reduceMotion ? { opacity: 0 } : { rotateY: -180, opacity: 0 }}
        animate={{
          rotateY: 0,
          opacity: 1,
          transition: reduceMotion
            ? tokenTween("--dur-mod-1", "--ease-standard")
            : tokenTween("--dur-slow-1", "--ease-expr-standard"),
        }}
        style={{ transformPerspective: 800 }}
      >
        <PlayerCard
          skin="gold"
          size="full"
          state={isYou ? "yours" : "default"}
          name={name}
          spotRole={role === "any" ? undefined : role}
          photoUrl={undefined}
          gamesPlayed={undefined}
          onSelect={undefined}
        />
      </motion.div>
      {canChange ? (
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="secondary" onClick={onMove}>
            {t("move")}
          </Button>
          <Button type="button" variant="danger" onClick={onLeave}>
            {t("leave")}
          </Button>
        </div>
      ) : undefined}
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
  readonly moving: boolean;
  readonly onBook: () => void;
  readonly onRetry: () => void;
  readonly onMove: () => void;
  readonly onKeep: () => void;
  readonly onLeave: () => void;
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
  moving,
  onBook,
  onRetry,
  onMove,
  onKeep,
  onLeave,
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

  const status =
    attempt?.status === "failed" ? (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-danger">{t("notSaved")}</p>
        <Button type="button" variant="secondary" onClick={onRetry}>
          {t("retry")}
        </Button>
      </div>
    ) : saving ? (
      <p className="text-text-muted">
        {attempt?.kind === "leave" ? t("leaving") : t("saving")}
      </p>
    ) : undefined;

  if (booked) {
    return (
      <div className="flex flex-col gap-3">
        {status}
        <div className="flex flex-wrap items-center gap-3">
          <span className="step-in">
            <StatusChip kind="in" />
          </span>
          {cancelled ? (
            <p className="w-full text-text-muted type-small">
              {t("readOnlyIn")}
            </p>
          ) : undefined}
          {bookable && moving ? (
            <>
              <p className="w-full text-text-muted type-small">
                {t("moveHint")}
              </p>
              <Button
                type="button"
                variant="secondary"
                size="dense"
                onClick={onKeep}
              >
                {t("cancelMove")}
              </Button>
            </>
          ) : bookable ? (
            <>
              <Button
                type="button"
                variant="secondary"
                size="dense"
                onClick={onMove}
                disabled={saving}
              >
                {t("move")}
              </Button>
              <Button
                type="button"
                variant="danger"
                size="dense"
                onClick={onLeave}
                disabled={saving}
              >
                <span className="md:hidden">{t("leaveShort")}</span>
                <span className="hidden md:inline">{t("leave")}</span>
              </Button>
            </>
          ) : undefined}
          {shareButton}
        </div>
      </div>
    );
  }

  if (cancelled || !bookable) {
    return <div className="flex flex-wrap gap-3">{shareButton}</div>;
  }

  return (
    <div className="flex flex-col gap-3">
      {status}
      <div className="flex flex-wrap items-center gap-3">
        {full && selected === undefined ? (
          <Button type="button" disabled>
            {t("fullButton")}
          </Button>
        ) : (
          <Button type="button" onClick={onBook} disabled={saving}>
            {selected === undefined ? t("book") : t("bookThis")}
          </Button>
        )}
        {shareButton}
      </div>
    </div>
  );
}
