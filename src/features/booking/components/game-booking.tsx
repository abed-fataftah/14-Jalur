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
import { joinWaitlist, leaveWaitlist } from "@/features/waitlist/actions";
import { OfferPanel } from "@/features/waitlist/components/offer-panel";
import {
  WaitlistPanel,
  waitlistShown,
} from "@/features/waitlist/components/waitlist-panel";
import { signInPath, withSpot, withWait } from "@/lib/auth/safe-next";
import type { ActionResult } from "@/lib/errors";
import { tokenTween } from "@/lib/motion-tokens";
import {
  dropSteps,
  dropTarget,
  keeperHeld,
  type DropPlace,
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
  /**
   * join and pass are the waitlist's (spec 0010): pass is Leave the waitlist,
   * or "No thanks" while a spot is held for you.
   */
  readonly kind: "book" | "move" | "leave" | "join" | "pass";
  readonly requestId: string;
  /** The target spot. Undefined for "Book a spot" (AC-3), leave, join and pass. */
  readonly slotNo: number | undefined;
  readonly status: "saving" | "failed";
  /** A leave after free time: the player confirmed the late dialog (spec 0011, AC-4). */
  readonly acceptLate?: boolean;
};

/** What the screen says while a write is on its way. */
const SAVING_WORDS = {
  book: "game.saving",
  move: "game.saving",
  leave: "game.leaving",
  join: "waitlist.joining",
  pass: "waitlist.passing",
} as const satisfies Readonly<Record<Attempt["kind"], string>>;

/** The waitlist's numbers and times in words, made on the server in club time. */
export type WaitlistWords = {
  /** The held spot's price. */
  readonly offerPrice: string;
  /** When the offer ends. */
  readonly offerUntil: string;
  /** What the caller's payer owes, when that stops them joining. */
  readonly owed: string | undefined;
};

/** Free leaving and late drops in words, made on the server in club time (spec 0011). */
export type LeaveWords = {
  /** "Free to leave until …" by the main button before booking; undefined when it does not apply. */
  readonly beforeBooking: string | undefined;
  /** The same on your booking while free time lasts. */
  readonly onBooking: string | undefined;
  /** Leaving now is a late drop: the button reads "I can't come". */
  readonly late: boolean;
  /** The free leave dialog's text. */
  readonly freeBody: string;
  /** The late dialog's text: what they will owe under the club's rule. */
  readonly lateBody: string;
  /** Said after a late drop. */
  readonly leftLate: string;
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
  /** A visitor pressed Join the waitlist before sign in (spec 0010, AC-3). */
  readonly returnWait: boolean;
  readonly waitlistWords: WaitlistWords;
  readonly leaveWords: LeaveWords;
};

/**
 * The booking part of the game page (spec 0006; pages/game.md): the pitch,
 * your card, the actions and the player list, kept live. Every write carries
 * a request id made at the gesture, and success shows only after the server
 * returns saved (AC-2, AC-5, AC-6, AC-8, AC-9, AC-11, AC-18). With no spot
 * to take, the same card and button join the waitlist, and a spot held for
 * you shows with Take the spot and No thanks (spec 0010, AC-27).
 */
export function GameBooking({
  game,
  intro,
  keepersUntil,
  returnSpot,
  returnWait,
  waitlistWords,
  leaveWords,
}: GameBookingProps) {
  const t = useTranslations();
  const router = useRouter();
  const live = useGameLive(game.id);
  const laptop = useMediaQuery("(min-width: 1024px)");
  const hintId = useId();
  const pitchRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  // Set when the card is picked up, so the first spot is said with it.
  const pickedUp = useRef(false);
  const [now] = useState(() => new Date());
  const [selected, setSelected] = useState<number | undefined>(undefined);
  const [aim, setAim] = useState<DropPlace | undefined>(undefined);
  const [attempt, setAttempt] = useState<Attempt | undefined>(undefined);
  const [moving, setMoving] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  // Free time ended while the leave dialog was open (cutoff_passed): show the
  // late dialog until the fresh page says so too.
  const [lateSeen, setLateSeen] = useState(false);
  const [viewedSlot, setViewedSlot] = useState<number | undefined>(undefined);
  const [sweepSlot, setSweepSlot] = useState<number | undefined>(undefined);
  const [announcement, setAnnouncement] = useState("");
  const [seen, setSeen] = useState({
    count: game.bookedCount,
    formation: game.formation,
    own: false,
    rank: game.waitlist.myRank,
    offerSlot: game.waitlist.offer?.slotNo,
  });
  const [, startTransition] = useTransition();

  const viewer = game.viewer;
  const booked = game.myBooking;
  const cancelled = game.status === "cancelled";
  const bookable = game.status === "open" && !game.started;
  const saving = attempt?.status === "saving";
  const { waitlist } = game;
  const offer = waitlist.offer;
  const waiting = waitlist.myRank !== undefined;
  const full = game.spotsLeft === 0;
  const position: SpotRole | undefined = viewer?.favouritePosition;
  const late = leaveWords.late || lateSeen;
  const ownRole = position === "any" ? undefined : position;

  // Fresh data after a live signal: say what changed, unless it was our own write.
  if (
    seen.count !== game.bookedCount ||
    seen.formation !== game.formation ||
    seen.rank !== waitlist.myRank ||
    seen.offerSlot !== offer?.slotNo
  ) {
    const message =
      offer !== undefined && seen.offerSlot !== offer.slotNo
        ? t("waitlist.offer.announce", {
            slot: offer.slotNo,
            price: waitlistWords.offerPrice,
            until: waitlistWords.offerUntil,
          })
        : seen.formation !== game.formation
          ? t("game.formationChanged", { formation: game.formation })
          : seen.own
            ? undefined
            : seen.offerSlot !== undefined &&
                offer === undefined &&
                booked === undefined
              ? t("waitlist.offer.ended")
              : waitlist.myRank !== undefined && seen.rank !== waitlist.myRank
                ? t("waitlist.yourNumber", { rank: waitlist.myRank })
                : seen.count !== game.bookedCount
                  ? t("game.othersBooked", { n: game.spotsLeft })
                  : undefined;
    setSeen({
      count: game.bookedCount,
      formation: game.formation,
      own: false,
      rank: waitlist.myRank,
      offerSlot: offer?.slotNo,
    });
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

  const waitHref = signInPath(withWait(`/g/${game.id}`));

  /** A spot the caller may book or move into now. Postgres decides; this only draws. */
  const mayTake = (spot: GameSpot): boolean =>
    !spot.taken &&
    spot.slotNo !== booked?.slotNo &&
    spot.offered !== "other" &&
    (spot.offered === "you" ||
      !keeperHeld(now, game.keepersOpenAt, spot.role, position));
  const canJoin = bookable && booked === undefined && waitlist.canJoin;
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
  /** Where the waitlist panel is, while the card may be dropped on it. */
  const panelRect = (): DOMRect | undefined =>
    canJoin ? panelRef.current?.getBoundingClientRect() : undefined;
  const findTarget = (centre: Point): DropPlace | undefined => {
    const rect = panelRect();
    const onPanel =
      rect !== undefined &&
      centre.x >= rect.left &&
      centre.x <= rect.right &&
      centre.y >= rect.top &&
      centre.y <= rect.bottom;
    return onPanel ? "waitlist" : dropTarget(centre, spotCentres());
  };
  const targetCentre = (place: DropPlace): Point | undefined => {
    if (place !== "waitlist") {
      return spotCentres().find((spot) => spot.slotNo === place)?.centre;
    }
    const rect = panelRect();
    return rect === undefined
      ? undefined
      : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  };
  const stepFrom = (
    place: DropPlace | undefined,
    direction: "next" | "previous",
  ) => dropSteps(takeable, canJoin, place, direction);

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
        const left = result.data as { readonly late?: boolean } | undefined;
        say(left?.late === true ? leaveWords.leftLate : t("game.left"));
        return;
      }
      if (next.kind === "join") {
        say(t("waitlist.joined"));
        return;
      }
      if (next.kind === "pass") {
        say(t(offer === undefined ? "waitlist.left" : "waitlist.offer.passed"));
        return;
      }
      if (offer !== undefined && next.slotNo === offer.slotNo) {
        trackEvent("waitlist_offer_taken");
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
      router.push(next.kind === "join" ? waitHref : signInHref(next.slotNo));
      return;
    }
    if (result.error === "cutoff_passed") {
      // The dialog stays open and turns into the late one (spec 0011, AC-4).
      setLateSeen(true);
      say(t(result.messageKey));
      router.refresh();
      return;
    }
    setLeaveOpen(false);
    const tookOffer = offer !== undefined && next.slotNo === offer.slotNo;
    const message =
      tookOffer &&
      (result.error === "spot_taken" || result.error === "spot_offered")
        ? t("waitlist.offer.ended")
        : result.error === "spot_taken"
          ? t("game.spotTaken")
          : t(result.messageKey);
    toast.error(message);
    say(message);
    router.refresh();
  };

  const send = (next: Attempt) => {
    setAttempt(next);
    setSweepSlot(undefined);
    say(t(SAVING_WORDS[next.kind]));
    startTransition(async () => {
      const own = { requestId: next.requestId, gameId: game.id };
      const call: Promise<ActionResult<unknown>> =
        next.kind === "leave"
          ? leaveGame({ ...own, acceptLate: next.acceptLate === true })
          : next.kind === "join"
            ? joinWaitlist(own)
            : next.kind === "pass"
              ? leaveWaitlist(own)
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
      // Updates after an await are not part of this transition, so they would
      // show before the refreshed page the action brings: the saving card would
      // drop while the old view still says not booked. Inside a transition
      // they commit with that page.
      startTransition(() => settle(next, result));
    });
  };

  /** A new gesture always gets a fresh request id (AC-8). */
  const start = (kind: Attempt["kind"], slotNo: number | undefined) => {
    if (viewer === undefined) {
      router.push(kind === "join" ? waitHref : signInHref(slotNo));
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

  /** Leave, free or late, as the dialog the player confirmed said. */
  const startLeave = (acceptLate: boolean) => {
    if (saving) {
      return;
    }
    send({
      kind: "leave",
      requestId: crypto.randomUUID(),
      slotNo: undefined,
      status: "saving",
      acceptLate,
    });
  };

  const dropOn = (place: DropPlace) => {
    if (place === "waitlist") {
      start("join", undefined);
    } else if (booked === undefined) {
      start("book", place);
    } else if (place !== booked.slotNo) {
      start("move", place);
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
    // The spot held for you: a tap takes it (spec 0010, AC-27).
    if (slotNo === offer?.slotNo) {
      start("book", slotNo);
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
    attempt !== undefined && attempt.slotNo !== undefined ? attempt : undefined;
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
    if (!spot.taken && spot.offered !== undefined) {
      return {
        slotNo: spot.slotNo,
        role: spot.role,
        status: spot.offered === "you" ? "offered-you" : "offered",
        player: undefined,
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
  // The same for Join the waitlist (spec 0010, AC-3): if a spot is free by
  // then, the server refuses with spot_free and the page says so.
  const returned = useRef(false);
  useEffect(() => {
    if ((returnSpot === undefined && !returnWait) || returned.current) {
      return;
    }
    returned.current = true;
    if (viewer !== undefined && booked === undefined && bookable) {
      if (returnSpot !== undefined) {
        queueMicrotask(() => start("book", returnSpot));
      } else if (!waiting) {
        queueMicrotask(() => start("join", undefined));
      }
    }
    router.replace(`/g/${game.id}`, { scroll: false });
  });

  // Somewhere to put the card: a spot they may take, or the waitlist.
  const canPlace = canJoin || takeable.length > 0;
  const canDrag = bookable && viewer !== undefined && viewer.active && !saving;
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
        onAim={(place) => {
          if (place === aim) {
            return;
          }
          setAim(place);
          if (place !== undefined) {
            const where =
              place === "waitlist"
                ? t("waitlist.title")
                : t("game.aimAt", {
                    slot: place,
                    spot: t(`role.${roleOf(place)}`),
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

  const offerSpot =
    offer === undefined
      ? undefined
      : game.spots.find((spot) => spot.slotNo === offer.slotNo);
  const offerPanel =
    offer === undefined || !bookable || booked !== undefined ? undefined : (
      <OfferPanel
        key={`${offer.expiresAt}:${offer.secondsLeft}`}
        spot={
          offerSpot === undefined || offerSpot.role === "any"
            ? t("waitlist.offer.spotAny", { slot: offer.slotNo })
            : t("waitlist.offer.spotRole", {
                slot: offer.slotNo,
                role: t(`role.${offerSpot.role}`),
              })
        }
        price={waitlistWords.offerPrice}
        until={waitlistWords.offerUntil}
        secondsLeft={offer.secondsLeft}
        busy={saving}
        onTake={() => start("book", offer.slotNo)}
        onPass={() => start("pass", undefined)}
      />
    );

  const actions = (
    <BookingActions
      booked={booked !== undefined}
      cancelled={cancelled}
      bookable={bookable}
      // Waiting with only held keeper spots open: nothing here to book.
      full={full || (waiting && takeable.length === 0)}
      waitlist={
        offerPanel !== undefined
          ? "offered"
          : canJoin
            ? "join"
            : waiting
              ? "waiting"
              : undefined
      }
      offerPanel={offerPanel}
      onJoin={() => start("join", undefined)}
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
      freeLine={
        booked === undefined ? leaveWords.beforeBooking : leaveWords.onBooking
      }
      late={late}
    />
  );

  const fullCard =
    viewed === undefined || viewedSlot === undefined ? undefined : (
      <FullCardView
        name={viewed.name}
        role={game.positionsMatter ? roleOf(viewedSlot) : "any"}
        isYou={viewed.isYou}
        canChange={viewed.isYou && bookable && !saving}
        late={late}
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
            selectedSlotNo={
              aim === undefined || aim === "waitlist" ? selected : aim
            }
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

        {bookable &&
        booked === undefined &&
        viewer !== undefined &&
        (canPlace || saving) ? (
          // Your card waits in the dock until it is on the pitch (phone and tablet).
          <div className="flex items-center gap-4 rounded-md bg-surface-1 p-3 lg:hidden">
            {draggable(
              <PlayerCard
                skin="gold"
                size="compact"
                state={
                  attempt?.kind === "book" && attempt.slotNo === undefined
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
            <p className="text-text-muted type-small">
              {t(canJoin ? "waitlist.dragMe" : "game.dragMe")}
            </p>
          </div>
        ) : undefined}

        {bookable && waitlistShown(waitlist, full) ? (
          <WaitlistPanel
            waitlist={waitlist}
            namesShown={game.namesShown}
            owed={waitlistWords.owed}
            aimed={aim === "waitlist"}
            busy={saving}
            panelRef={panelRef}
            onJoin={() => start("join", undefined)}
            onLeave={() => start("pass", undefined)}
          />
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
            {bookable && canDrag && (booked !== undefined || canPlace) ? (
              <p className="text-text-muted type-small">
                {booked !== undefined
                  ? t("game.dragToMove")
                  : t(canJoin ? "waitlist.dragMe" : "game.dragMe")}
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
        title={late ? t("game.lateTitle") : t("game.leaveConfirmTitle")}
        body={late ? leaveWords.lateBody : leaveWords.freeBody}
        safeLabel={t("game.leaveCancel")}
        confirmLabel={late ? t("game.lateConfirm") : t("game.leaveConfirm")}
        onConfirm={() => startLeave(late)}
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
  /** Leaving now is late: the button reads "I can't come" (spec 0011). */
  readonly late: boolean;
  readonly onMove: () => void;
  readonly onLeave: () => void;
};

/** A player's full card (laptop panel, phone sheet). Your own also offers Move and Leave. */
function FullCardView({
  name,
  role,
  isYou,
  canChange,
  late,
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
            {late ? t("cantCome") : t("leave")}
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
  /**
   * offered: a spot is held for the caller. join: no spot they can take, so
   * the main button joins the waitlist. waiting: they are on it.
   */
  readonly waitlist: "offered" | "join" | "waiting" | undefined;
  readonly offerPanel: ReactNode;
  readonly onJoin: () => void;
  readonly selected: number | undefined;
  readonly attempt: Attempt | undefined;
  readonly moving: boolean;
  readonly onBook: () => void;
  readonly onRetry: () => void;
  readonly onMove: () => void;
  readonly onKeep: () => void;
  readonly onLeave: () => void;
  readonly onShare: () => void;
  /** "Free to leave until …", or undefined when it does not apply (spec 0011, AC-2). */
  readonly freeLine: string | undefined;
  /** Leaving now is late: the button reads "I can't come". */
  readonly late: boolean;
};

/** The primary and secondary actions for the state the game and the caller are in. */
function BookingActions({
  booked,
  cancelled,
  bookable,
  full,
  waitlist,
  offerPanel,
  onJoin,
  selected,
  attempt,
  moving,
  onBook,
  onRetry,
  onMove,
  onKeep,
  onLeave,
  onShare,
  freeLine,
  late,
}: BookingActionsProps) {
  const t = useTranslations("game");
  const tAll = useTranslations();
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
      <p className="text-text-muted">{tAll(SAVING_WORDS[attempt.kind])}</p>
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
                <span className="md:hidden">
                  {late ? t("cantComeShort") : t("leaveShort")}
                </span>
                <span className="hidden md:inline">
                  {late ? t("cantCome") : t("leave")}
                </span>
              </Button>
            </>
          ) : undefined}
          {shareButton}
        </div>
        {bookable && freeLine !== undefined ? (
          <p className="text-text-muted type-small" data-testid="free-line">
            {freeLine}
          </p>
        ) : undefined}
      </div>
    );
  }

  if (cancelled || !bookable) {
    return <div className="flex flex-wrap gap-3">{shareButton}</div>;
  }

  return (
    <div className="flex flex-col gap-3">
      {offerPanel}
      {status}
      <div className="flex flex-wrap items-center gap-3">
        {waitlist === "offered" ? (
          // Take the spot is the one main button; another open spot the
          // player picked can still be booked instead.
          selected === undefined ? undefined : (
            <Button
              type="button"
              variant="secondary"
              onClick={onBook}
              disabled={saving}
            >
              {t("bookThis")}
            </Button>
          )
        ) : waitlist === "join" ? (
          <Button type="button" onClick={onJoin} disabled={saving}>
            {tAll("waitlist.join")}
          </Button>
        ) : waitlist === "waiting" && full && selected === undefined ? (
          <StatusChip kind="waiting" />
        ) : full && selected === undefined ? (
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
      {freeLine === undefined || waitlist === "waiting" ? undefined : (
        <p className="text-text-muted type-small" data-testid="free-line">
          {freeLine}
        </p>
      )}
    </div>
  );
}
