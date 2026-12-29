"use client";

import { useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { PlusIcon } from "lucide-react";
import { cn } from "cn";
import { Pitch } from "@/components/pitch/pitch";
import { PlayerCard } from "@/components/pitch/player-card";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { StatusChip } from "@/components/status-chip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import type { OwnerBooking, OwnerGameView } from "@/features/games/queries";
import type { ActionResult } from "@/lib/errors";
import {
  dropSteps,
  dropTarget,
  keeperHeld,
  type Point,
} from "@/lib/pitch/drag";
import type { PitchSpot, SpotRole } from "@/lib/pitch/types";
import { useQuickUndo } from "@/features/activity/components/use-quick-undo";
import type { UndoContext } from "@/features/activity/components/undo-confirm";
import { clearNoShow, markNoShow } from "@/features/cancellations/actions";
import { WaitlistManager } from "@/features/waitlist/components/waitlist-manager";
import type { WaitingRow } from "@/features/waitlist/queries";
import { addPlayer, moveBooking, removeBooking } from "../actions";
import type { BookablePlayer } from "../queries";
import { AddPlayerDialog, type SpotChoice } from "./add-player-dialog";
import { ConfirmSheet } from "./confirm-sheet";
import { DraggableCard } from "./draggable-card";
import { useGameLive } from "./use-game-live";

/** An admin write in flight. Retry is a new gesture, so each gets a fresh id. */
type Saving = {
  readonly bookingId: string;
  /** The target of a move or swap; undefined for a remove. */
  readonly slotNo: number | undefined;
};

type Swap = { readonly from: OwnerBooking; readonly to: OwnerBooking };

/** A write that needs a spot held for someone waiting, until the admin says yes (spec 0010, AC-21). */
type Override = { readonly name: string; readonly run: () => void };

type OwnerGameBookingProps = {
  readonly game: OwnerGameView;
  readonly players: readonly BookablePlayer[];
  readonly allowedCountries: readonly string[];
  /** The club currency, for the owed warning in Add a player. */
  readonly currency: string;
  /** The club's time zone, for "Offered until". */
  readonly timeZone: string;
  /** Cancel this game and Stop the weekly game, for games power holders. */
  readonly dangerActions: ReactNode;
  /**
   * The caller holds the payments power, so the No show dialog offers
   * "Still owes" (spec 0011, AC-11). Postgres checks it per person.
   */
  readonly mayLetOff: boolean;
};

/**
 * The owner game view's booking tools (spec 0006, AC-12 to AC-15;
 * pages/owner-game.md): the booked count and the full list, Add a player,
 * drag or Move to another spot, drop on a taken spot to swap after a
 * confirm, and Remove. Tools show only to bookings power holders and only
 * while the game is open and has not ended. The screen changes only after
 * the server returns, and stays live. The waitlist sits under the players
 * (spec 0010, AC-17 to AC-21); putting anyone on a spot held for someone
 * waiting asks first.
 */
export function OwnerGameBooking({
  game,
  players,
  allowedCountries,
  currency,
  timeZone,
  dangerActions,
  mayLetOff,
}: OwnerGameBookingProps) {
  const t = useTranslations();
  const router = useRouter();
  const live = useGameLive(game.id);
  const pitchRef = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState<Saving | undefined>(undefined);
  const [aim, setAim] = useState<number | undefined>(undefined);
  const [addOpen, setAddOpen] = useState(false);
  const [addSlot, setAddSlot] = useState<number | undefined>(undefined);
  const [moving, setMoving] = useState<OwnerBooking | undefined>(undefined);
  const [bookingIn, setBookingIn] = useState<WaitingRow | undefined>(undefined);
  const [addWaitingOpen, setAddWaitingOpen] = useState(false);
  const [override, setOverride] = useState<Override | undefined>(undefined);
  const [removing, setRemoving] = useState<OwnerBooking | undefined>(undefined);
  // "They dropped late" in the Remove dialog: off each time it opens (spec 0011, AC-8).
  const [removeLate, setRemoveLate] = useState(false);
  const [swap, setSwap] = useState<Swap | undefined>(undefined);
  // No show and Clear no show, from kickoff (spec 0011, AC-10, AC-11).
  const [marking, setMarking] = useState<OwnerBooking | undefined>(undefined);
  const [stillOwes, setStillOwes] = useState(true);
  const [clearing, setClearing] = useState<OwnerBooking | undefined>(undefined);
  const [announcement, setAnnouncement] = useState("");
  const [, startTransition] = useTransition();
  const quickUndo = useQuickUndo();

  const cancelled = game.status === "cancelled";
  const writable = game.canBook && game.status === "open" && !game.ended;
  // Every spot is booked. A spot held for someone waiting still counts as
  // open here: an admin may use it after a confirm.
  const full = game.bookedCount >= game.spots.length;
  const queueWritable = writable && !game.started;
  const roleWord = (role: SpotRole) => t(`role.${role}`);
  const spotLabel = (slotNo: number, role: SpotRole) =>
    t("ownerGame.spotLabel", { slot: slotNo, role: roleWord(role) });
  const openSpots: readonly SpotChoice[] = game.spots
    .filter((spot) => !spot.taken)
    .map((spot) => ({
      slotNo: spot.slotNo,
      label: spotLabel(spot.slotNo, spot.role),
    }));
  const offerOn = new Map(game.offers.map((offer) => [offer.slotNo, offer]));
  /** An open spot's label, with who it is offered to. */
  const choiceLabel = (spot: SpotChoice): string => {
    const offer = offerOn.get(spot.slotNo);
    return offer === undefined
      ? spot.label
      : t("waitlist.offeredSpot", { spot: spot.label, name: offer.name });
  };
  const [now] = useState(() => new Date());
  // With a spot anyone could book, there is no need to wait.
  const openToAll = game.spots.some(
    (spot) =>
      !spot.taken &&
      spot.offered === undefined &&
      !keeperHeld(now, game.keepersOpenAt, spot.role, "any"),
  );
  const queueShown = game.waiting.length > 0 || (queueWritable && !openToAll);
  const bySlot = new Map(
    game.bookings.map((booking) => [booking.slotNo, booking]),
  );
  const allSlots = game.spots.map((spot) => spot.slotNo);

  const say = (message: string) => setAnnouncement(message);

  const finish = (
    result:
      ActionResult<{ readonly activityId: string | undefined }> | undefined,
    done: string,
    undoContext: UndoContext | undefined,
  ): void => {
    setSaving(undefined);
    if (result === undefined || (!result.ok && result.error === "unknown")) {
      toast.error(t("ownerGame.notSaved"));
      say(t("ownerGame.notSaved"));
      return;
    }
    if (!result.ok) {
      const message = t(result.messageKey);
      toast.error(message);
      say(message);
      router.refresh();
      return;
    }
    quickUndo(done, result.data.activityId, undoContext);
    say(done);
  };

  const move = (
    booking: OwnerBooking,
    slotNo: number,
    expected: OwnerBooking | undefined,
    expectedOfferId?: string,
  ) => {
    const offer = offerOn.get(slotNo);
    if (offer !== undefined && expectedOfferId === undefined) {
      setMoving(undefined);
      setOverride({
        name: offer.name,
        run: () => move(booking, slotNo, expected, offer.offerId),
      });
      return;
    }
    setSaving({ bookingId: booking.bookingId, slotNo });
    setMoving(undefined);
    setSwap(undefined);
    startTransition(async () => {
      const result = await moveBooking({
        requestId: crypto.randomUUID(),
        gameId: game.id,
        bookingId: booking.bookingId,
        slotNo,
        expectedHolderBookingId: expected?.bookingId,
        expectedOfferId,
      }).catch(() => undefined);
      // After the await: commit with the refreshed page the action brings.
      startTransition(() =>
        finish(
          result,
          result?.ok === true && result.data.swapped && expected !== undefined
            ? t("ownerGame.swap.done", { a: booking.name, b: expected.name })
            : t("ownerGame.moveSheet.moved", { name: booking.name }),
          { slotNo: booking.slotNo, name: booking.name },
        ),
      );
    });
  };

  /** Book in now (spec 0010, AC-21): a waiting person straight onto an open spot. */
  const bookIn = (
    row: WaitingRow,
    slotNo: number,
    expectedOfferId?: string,
  ) => {
    const offer = offerOn.get(slotNo);
    setBookingIn(undefined);
    if (
      offer !== undefined &&
      offer.personId !== row.personId &&
      expectedOfferId === undefined
    ) {
      setOverride({
        name: offer.name,
        run: () => bookIn(row, slotNo, offer.offerId),
      });
      return;
    }
    startTransition(async () => {
      const result = await addPlayer({
        requestId: crypto.randomUUID(),
        gameId: game.id,
        slotNo,
        personId: row.personId,
        expectedOfferId,
      }).catch(() => undefined);
      startTransition(() =>
        finish(result, t("ownerGame.add.added", { name: row.name }), undefined),
      );
    });
  };

  const remove = (booking: OwnerBooking, droppedLate: boolean) => {
    setSaving({ bookingId: booking.bookingId, slotNo: undefined });
    startTransition(async () => {
      const result = await removeBooking({
        requestId: crypto.randomUUID(),
        gameId: game.id,
        bookingId: booking.bookingId,
        droppedLate,
      }).catch(() => undefined);
      // After the await: commit with the refreshed page the action brings.
      startTransition(() => {
        setRemoving(undefined);
        finish(result, t("ownerGame.remove.done", { name: booking.name }), {
          slotNo: booking.slotNo,
          name: booking.name,
        });
      });
    });
  };

  /** A mark saved: no Undo yet for marks (spec 0011, build step 7). */
  const finishMark = (
    result:
      ActionResult<{ readonly activityId: string | undefined }> | undefined,
    done: string,
  ): void =>
    finish(
      result?.ok === true
        ? { ...result, data: { activityId: undefined } }
        : result,
      done,
      undefined,
    );

  const markAs = (booking: OwnerBooking, owes: boolean) => {
    setSaving({ bookingId: booking.bookingId, slotNo: booking.slotNo });
    startTransition(async () => {
      const result = await markNoShow({
        requestId: crypto.randomUUID(),
        gameId: game.id,
        bookingId: booking.bookingId,
        stillOwes: owes,
      }).catch(() => undefined);
      startTransition(() => {
        setMarking(undefined);
        finishMark(result, t("ownerGame.noShow.done", { name: booking.name }));
      });
    });
  };

  const clearMark = (booking: OwnerBooking) => {
    setSaving({ bookingId: booking.bookingId, slotNo: booking.slotNo });
    startTransition(async () => {
      const result = await clearNoShow({
        requestId: crypto.randomUUID(),
        gameId: game.id,
        bookingId: booking.bookingId,
      }).catch(() => undefined);
      startTransition(() => {
        setClearing(undefined);
        finishMark(
          result,
          t("ownerGame.clearNoShow.done", { name: booking.name }),
        );
      });
    });
  };

  /** Dropped on a spot: an open one moves, a taken one asks to swap. */
  const dropOn = (booking: OwnerBooking, slotNo: number) => {
    if (slotNo === booking.slotNo) {
      return;
    }
    const holder = bySlot.get(slotNo);
    if (holder === undefined) {
      move(booking, slotNo, undefined);
      return;
    }
    setSwap({ from: booking, to: holder });
  };

  const centres = (except: number) => {
    const root = pitchRef.current;
    if (root === null) {
      return [];
    }
    return allSlots
      .filter((slotNo) => slotNo !== except)
      .flatMap((slotNo) => {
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

  const spots: readonly PitchSpot[] = game.spots.map((spot): PitchSpot => {
    const booking = bySlot.get(spot.slotNo);
    const movingHere =
      saving?.slotNo === spot.slotNo
        ? game.bookings.find((one) => one.bookingId === saving.bookingId)
        : undefined;
    if (movingHere !== undefined) {
      return {
        slotNo: spot.slotNo,
        role: spot.role,
        status: "taken",
        player: {
          name: movingHere.name,
          photoUrl: undefined,
          state: "pending",
          key: movingHere.bookingId,
        },
      };
    }
    if (booking !== undefined && booking.bookingId !== saving?.bookingId) {
      return {
        slotNo: spot.slotNo,
        role: spot.role,
        status: "taken",
        player: {
          name: booking.name,
          photoUrl: undefined,
          state: "default",
          key: booking.bookingId,
        },
      };
    }
    if (booking !== undefined && saving?.slotNo === undefined) {
      // Being removed: shown saving until the server answers.
      return {
        slotNo: spot.slotNo,
        role: spot.role,
        status: "taken",
        player: {
          name: booking.name,
          photoUrl: undefined,
          state: "pending",
          key: booking.bookingId,
        },
      };
    }
    const offer = offerOn.get(spot.slotNo);
    return {
      slotNo: spot.slotNo,
      role: spot.role,
      status: offer === undefined ? "open" : "offered",
      player: undefined,
      offeredTo: offer?.name,
    };
  });

  const cardFor = (spot: PitchSpot, card: ReactNode) => {
    const booking = bySlot.get(spot.slotNo);
    if (
      booking === undefined ||
      !writable ||
      spot.player?.state !== "default"
    ) {
      return card;
    }
    return (
      <DraggableCard
        ghost={
          <PlayerCard
            skin="gold"
            size="compact"
            state="lifted"
            name={booking.name}
            spotRole={undefined}
            photoUrl={undefined}
            gamesPlayed={undefined}
            onSelect={undefined}
          />
        }
        describedBy="owner-card-hint"
        disabled={saving !== undefined}
        findTarget={(centre: Point) =>
          dropTarget(centre, centres(booking.slotNo))
        }
        targetCentre={(place) =>
          centres(booking.slotNo).find((one) => one.slotNo === place)?.centre
        }
        stepFrom={(place, direction) =>
          dropSteps(
            allSlots.filter((one) => one !== booking.slotNo),
            false,
            place,
            direction,
          )
        }
        onStart={() => say(t("game.pickedUp"))}
        onAim={(place) => {
          // The waitlist is never a target here (dropSteps, findTarget).
          const slotNo = place === "waitlist" ? undefined : place;
          if (slotNo === aim) {
            return;
          }
          setAim(slotNo);
          if (slotNo !== undefined) {
            const holder = bySlot.get(slotNo);
            say(
              holder === undefined
                ? t("game.aimAt", {
                    slot: slotNo,
                    spot: roleWord(
                      game.spots.find((one) => one.slotNo === slotNo)?.role ??
                        "any",
                    ),
                  })
                : t("game.aimAt", { slot: slotNo, spot: holder.name }),
            );
          }
        }}
        onDrop={(place) => {
          if (place !== "waitlist") {
            dropOn(booking, place);
          }
        }}
        onDropOutside={() => say(t("game.droppedOutside"))}
        onCancel={() => say(t("game.dropCancelled"))}
        onTap={() => setMoving(booking)}
      >
        {card}
      </DraggableCard>
    );
  };

  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1fr)_300px] lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="flex min-w-0 flex-col gap-3">
        <p
          className={cn(
            "flex items-center gap-2 self-end type-small",
            live === "live" ? "text-text-muted" : "text-warning",
          )}
          data-testid="live-dot"
          data-state={live}
        >
          <span
            aria-hidden="true"
            className={cn(
              "size-2 rounded-full",
              live === "live" ? "bg-success" : "bg-warning",
            )}
          />
          {live === "live" ? t("game.live") : t("game.reconnecting")}
        </p>
        <div
          ref={pitchRef}
          className={cn("min-w-0", cancelled && "opacity-60")}
        >
          <Pitch
            mode="two-sides"
            tilted={false}
            skin="gold"
            formation={game.formation}
            playersPerSide={game.playersPerSide}
            positionsMatter={game.positionsMatter}
            spots={spots}
            selectedSlotNo={aim}
            onPickSpot={
              writable
                ? (slotNo) => {
                    setAddSlot(slotNo);
                    setAddOpen(true);
                  }
                : undefined
            }
            onPickCard={undefined}
            renderCard={cardFor}
          />
        </div>
        {writable ? (
          <p id="owner-card-hint" className="text-text-muted type-small">
            {t("ownerGame.help")}
          </p>
        ) : undefined}
      </div>

      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-3 rounded-lg border border-hairline bg-surface-1 p-4">
          <Progress
            value={game.bookedCount}
            max={game.playerLimit}
            aria-label={t("ownerGame.booked", {
              n: game.bookedCount,
              limit: game.playerLimit,
            })}
          >
            <span className="flex w-full items-center justify-between gap-2 tabular-nums type-h3">
              {t("ownerGame.booked", {
                n: game.bookedCount,
                limit: game.playerLimit,
              })}
              {full ? <StatusChip kind="full" /> : undefined}
            </span>
          </Progress>
          {game.bookedCount === 0 && !cancelled ? (
            <p className="text-text-muted type-small">{t("ownerGame.empty")}</p>
          ) : undefined}
          {writable ? (
            <Button
              type="button"
              disabled={full}
              onClick={() => {
                setAddSlot(undefined);
                setAddOpen(true);
              }}
            >
              <PlusIcon aria-hidden="true" />
              {full ? t("ownerGame.full") : t("ownerGame.addOpen")}
            </Button>
          ) : undefined}
          {game.canBook && game.ended && game.status === "open" ? (
            <p className="text-text-muted type-small">{t("ownerGame.ended")}</p>
          ) : undefined}
          {game.canMark ? (
            <p className="text-text-muted type-small">
              {t("ownerGame.markHelp")}
            </p>
          ) : undefined}
        </div>

        {game.bookings.length > 0 ? (
          <section
            aria-labelledby="owner-players"
            className="flex flex-col gap-2"
          >
            <h2 id="owner-players" className="type-h3">
              {t("ownerGame.players")}
            </h2>
            <ol className="flex flex-col divide-y divide-hairline">
              {game.bookings.map((booking) => (
                <OwnerPlayerRow
                  key={booking.bookingId}
                  booking={booking}
                  roleShown={
                    game.positionsMatter && booking.role !== "any"
                      ? roleWord(booking.role)
                      : undefined
                  }
                  movable={writable}
                  removable={writable && !game.started}
                  markable={game.canMark && !booking.isSelf}
                  busy={saving !== undefined}
                  onMove={() => setMoving(booking)}
                  onRemove={() => {
                    setRemoveLate(false);
                    setRemoving(booking);
                  }}
                  onNoShow={() => {
                    setStillOwes(true);
                    setMarking(booking);
                  }}
                  onClearNoShow={() => setClearing(booking)}
                />
              ))}
            </ol>
          </section>
        ) : undefined}

        {queueShown ? (
          <WaitlistManager
            gameId={game.id}
            rows={game.waiting}
            tools={queueWritable}
            timeZone={timeZone}
            currency={currency}
            onBookIn={setBookingIn}
            onAdd={() => setAddWaitingOpen(true)}
            onSay={say}
          />
        ) : undefined}

        {dangerActions}
      </div>

      {writable ? (
        <AddPlayerDialog
          key={`${addOpen}-${addSlot ?? "none"}`}
          open={addOpen}
          onOpenChange={setAddOpen}
          gameId={game.id}
          list="spot"
          spots={openSpots.map((spot) => ({
            ...spot,
            label: choiceLabel(spot),
          }))}
          offers={game.offers}
          initialSlot={
            addSlot ??
            (
              openSpots.find((spot) => !offerOn.has(spot.slotNo)) ??
              openSpots[0]
            )?.slotNo
          }
          players={players}
          allowedCountries={allowedCountries}
          currency={currency}
          onAdded={(name) => {
            setAddOpen(false);
            say(t("ownerGame.add.added", { name }));
          }}
        />
      ) : undefined}

      {queueWritable ? (
        <AddPlayerDialog
          key={`waiting-${addWaitingOpen}`}
          open={addWaitingOpen}
          onOpenChange={setAddWaitingOpen}
          gameId={game.id}
          list="waitlist"
          spots={[]}
          offers={[]}
          initialSlot={undefined}
          players={players}
          allowedCountries={allowedCountries}
          currency={currency}
          onAdded={(name) => {
            setAddWaitingOpen(false);
            say(t("waitlist.manager.added", { name }));
          }}
        />
      ) : undefined}

      <ResponsiveSheet
        open={bookingIn !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setBookingIn(undefined);
          }
        }}
        title={t("waitlist.manager.bookInTitle", {
          name: bookingIn?.name ?? "",
        })}
      >
        <p className="text-text-muted">
          {openSpots.length === 0
            ? t("waitlist.manager.bookInNone")
            : t("ownerGame.moveSheet.body")}
        </p>
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {openSpots.map((spot) => (
            <li key={spot.slotNo}>
              <Button
                type="button"
                variant="secondary"
                className="h-auto min-h-11 w-full justify-start text-left whitespace-normal"
                onClick={() => {
                  if (bookingIn !== undefined) {
                    bookIn(bookingIn, spot.slotNo);
                  }
                }}
              >
                {choiceLabel(spot)}
              </Button>
            </li>
          ))}
        </ul>
      </ResponsiveSheet>

      <ConfirmSheet
        open={override !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setOverride(undefined);
          }
        }}
        title={t("waitlist.override.title", { name: override?.name ?? "" })}
        body={t("waitlist.override.body", { name: override?.name ?? "" })}
        safeLabel={t("ownerGame.keep")}
        confirmLabel={t("waitlist.override.confirm")}
        tone="plain"
        onConfirm={() => {
          setOverride(undefined);
          override?.run();
        }}
        busy={saving !== undefined}
      />

      <ResponsiveSheet
        open={moving !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setMoving(undefined);
          }
        }}
        title={t("ownerGame.moveSheet.title", { name: moving?.name ?? "" })}
      >
        <p className="text-text-muted">
          {openSpots.length === 0
            ? t("ownerGame.moveSheet.none")
            : t("ownerGame.moveSheet.body")}
        </p>
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {openSpots.map((spot) => (
            <li key={spot.slotNo}>
              <Button
                type="button"
                variant="secondary"
                className="h-auto min-h-11 w-full justify-start text-left whitespace-normal"
                onClick={() => {
                  if (moving !== undefined) {
                    move(moving, spot.slotNo, undefined);
                  }
                }}
              >
                {choiceLabel(spot)}
              </Button>
            </li>
          ))}
        </ul>
      </ResponsiveSheet>

      <ConfirmSheet
        open={removing !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setRemoving(undefined);
          }
        }}
        title={t("ownerGame.remove.title", { name: removing?.name ?? "" })}
        body={t("ownerGame.remove.body")}
        safeLabel={t("ownerGame.keep")}
        confirmLabel={t("ownerGame.remove.confirm")}
        onConfirm={() => {
          if (removing !== undefined) {
            remove(removing, removing.mayMarkLate && removeLate);
          }
        }}
        busy={saving !== undefined}
        extra={
          removing?.mayMarkLate === true ? (
            <label className="flex min-h-11 items-center justify-between gap-4 py-2">
              <span className="flex flex-col gap-1">
                <span className="font-semibold">
                  {t("ownerGame.remove.droppedLate")}
                </span>
                <span className="text-text-muted type-small">
                  {t("ownerGame.remove.droppedLateHelp")}
                </span>
              </span>
              <Switch
                checked={removeLate}
                onCheckedChange={(checked) => setRemoveLate(checked)}
              />
            </label>
          ) : undefined
        }
      />

      <ConfirmSheet
        open={swap !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setSwap(undefined);
          }
        }}
        title={t("ownerGame.swap.title", {
          a: swap?.from.name ?? "",
          b: swap?.to.name ?? "",
        })}
        body={t("ownerGame.swap.body")}
        safeLabel={t("ownerGame.keep")}
        confirmLabel={t("ownerGame.swap.confirm")}
        tone="plain"
        onConfirm={() => {
          if (swap !== undefined) {
            move(swap.from, swap.to.slotNo, swap.to);
          }
        }}
        busy={saving !== undefined}
      />

      <ConfirmSheet
        open={marking !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setMarking(undefined);
          }
        }}
        title={t("ownerGame.noShow.title", { name: marking?.name ?? "" })}
        body={t("ownerGame.noShow.body")}
        safeLabel={t("ownerGame.keep")}
        confirmLabel={t("ownerGame.noShow.confirm")}
        tone="plain"
        onConfirm={() => {
          if (marking !== undefined) {
            markAs(marking, !mayLetOff || stillOwes);
          }
        }}
        busy={saving !== undefined}
        extra={
          mayLetOff ? (
            <label className="flex min-h-11 items-center justify-between gap-4 py-2">
              <span className="flex flex-col gap-1">
                <span className="font-semibold">
                  {t("ownerGame.noShow.stillOwes")}
                </span>
                <span className="text-text-muted type-small">
                  {t("ownerGame.noShow.stillOwesHelp")}
                </span>
              </span>
              <Switch
                checked={stillOwes}
                onCheckedChange={(checked) => setStillOwes(checked)}
              />
            </label>
          ) : undefined
        }
      />

      <ConfirmSheet
        open={clearing !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setClearing(undefined);
          }
        }}
        title={t("ownerGame.clearNoShow.title", { name: clearing?.name ?? "" })}
        body={t("ownerGame.clearNoShow.body")}
        safeLabel={t("ownerGame.keep")}
        confirmLabel={t("ownerGame.clearNoShow.confirm")}
        tone="plain"
        onConfirm={() => {
          if (clearing !== undefined) {
            clearMark(clearing);
          }
        }}
        busy={saving !== undefined}
      />

      <p aria-live="polite" className="sr-only" data-testid="owner-live">
        {announcement}
      </p>
    </div>
  );
}

type OwnerPlayerRowProps = {
  readonly booking: OwnerBooking;
  readonly roleShown: string | undefined;
  readonly movable: boolean;
  /** Before kickoff only: from kickoff Remove becomes No show (spec 0011, AC-10). */
  readonly removable: boolean;
  /** No show or Clear no show, never on the caller's own booking. */
  readonly markable: boolean;
  readonly busy: boolean;
  readonly onMove: () => void;
  readonly onRemove: () => void;
  readonly onNoShow: () => void;
  readonly onClearNoShow: () => void;
};

/**
 * One booked player: name, Walk-up and No show tags, last 4 digits, role,
 * and Move, Remove, No show or Clear no show (44 targets).
 */
function OwnerPlayerRow({
  booking,
  roleShown,
  movable,
  removable,
  markable,
  busy,
  onMove,
  onRemove,
  onNoShow,
  onClearNoShow,
}: OwnerPlayerRowProps) {
  const t = useTranslations("ownerGame");
  return (
    <li className="flex min-h-13 flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex flex-wrap items-center gap-2">
          <span className="truncate font-semibold">{booking.name}</span>
          {booking.walkUp ? (
            <Badge variant="neutral">{t("walkUp")}</Badge>
          ) : undefined}
          {booking.noShow ? (
            <Badge variant="neutral">{t("noShowBadge")}</Badge>
          ) : undefined}
        </span>
        <span className="text-text-muted type-small">
          {[
            roleShown,
            booking.last4 === undefined
              ? undefined
              : t("phoneEnd", { last4: booking.last4 }),
          ]
            .filter((part) => part !== undefined)
            .join(" · ")}
        </span>
      </span>
      {movable || removable || markable ? (
        <span className="flex gap-2">
          {movable ? (
            <Button
              type="button"
              variant="secondary"
              size="dense"
              aria-label={t("list.moveLabel", { name: booking.name })}
              disabled={busy}
              onClick={onMove}
            >
              {t("list.move")}
            </Button>
          ) : undefined}
          {removable ? (
            <Button
              type="button"
              variant="danger"
              size="dense"
              aria-label={t("list.removeLabel", { name: booking.name })}
              disabled={busy}
              onClick={onRemove}
            >
              {t("list.remove")}
            </Button>
          ) : undefined}
          {markable && booking.noShow ? (
            <Button
              type="button"
              variant="secondary"
              size="dense"
              aria-label={t("list.clearNoShowLabel", { name: booking.name })}
              disabled={busy}
              onClick={onClearNoShow}
            >
              {t("list.clearNoShow")}
            </Button>
          ) : undefined}
          {markable && !booking.noShow ? (
            <Button
              type="button"
              variant="danger"
              size="dense"
              aria-label={t("list.noShowLabel", { name: booking.name })}
              disabled={busy}
              onClick={onNoShow}
            >
              {t("list.noShow")}
            </Button>
          ) : undefined}
        </span>
      ) : undefined}
    </li>
  );
}
