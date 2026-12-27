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
import type { OwnerBooking, OwnerGameView } from "@/features/games/queries";
import type { ActionResult } from "@/lib/errors";
import { dropTarget, keyboardSteps, type Point } from "@/lib/pitch/drag";
import type { PitchSpot, SpotRole } from "@/lib/pitch/types";
import { useQuickUndo } from "@/features/activity/components/use-quick-undo";
import type { UndoContext } from "@/features/activity/components/undo-confirm";
import { moveBooking, removeBooking } from "../actions";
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

type OwnerGameBookingProps = {
  readonly game: OwnerGameView;
  readonly players: readonly BookablePlayer[];
  readonly allowedCountries: readonly string[];
  /** The club currency, for the owed warning in Add a player. */
  readonly currency: string;
  /** Cancel this game and Stop the weekly game, for games power holders. */
  readonly dangerActions: ReactNode;
};

/**
 * The owner game view's booking tools (spec 0006, AC-12 to AC-15;
 * pages/owner-game.md): the booked count and the full list, Add a player,
 * drag or Move to another spot, drop on a taken spot to swap after a
 * confirm, and Remove. Tools show only to bookings power holders and only
 * while the game is open and has not ended. The screen changes only after
 * the server returns, and stays live.
 */
export function OwnerGameBooking({
  game,
  players,
  allowedCountries,
  currency,
  dangerActions,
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
  const [removing, setRemoving] = useState<OwnerBooking | undefined>(undefined);
  const [swap, setSwap] = useState<Swap | undefined>(undefined);
  const [announcement, setAnnouncement] = useState("");
  const [, startTransition] = useTransition();
  const quickUndo = useQuickUndo();

  const cancelled = game.status === "cancelled";
  const writable = game.canBook && game.status === "open" && !game.ended;
  const full = game.spotsLeft === 0;
  const roleWord = (role: SpotRole) => t(`role.${role}`);
  const spotLabel = (slotNo: number, role: SpotRole) =>
    t("ownerGame.spotLabel", { slot: slotNo, role: roleWord(role) });
  const openSpots: readonly SpotChoice[] = game.spots
    .filter((spot) => !spot.taken)
    .map((spot) => ({
      slotNo: spot.slotNo,
      label: spotLabel(spot.slotNo, spot.role),
    }));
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
  ) => {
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

  const remove = (booking: OwnerBooking) => {
    setSaving({ bookingId: booking.bookingId, slotNo: undefined });
    startTransition(async () => {
      const result = await removeBooking({
        requestId: crypto.randomUUID(),
        gameId: game.id,
        bookingId: booking.bookingId,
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
    return {
      slotNo: spot.slotNo,
      role: spot.role,
      status: "open",
      player: undefined,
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
        targetCentre={(slotNo) =>
          centres(booking.slotNo).find((one) => one.slotNo === slotNo)?.centre
        }
        stepFrom={(slotNo, direction) =>
          keyboardSteps(
            allSlots,
            slotNo,
            direction,
            (one) => one !== booking.slotNo,
          )
        }
        onStart={() => say(t("game.pickedUp"))}
        onAim={(slotNo) => {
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
        onDrop={(slotNo) => dropOn(booking, slotNo)}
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
                  tools={writable}
                  busy={saving !== undefined}
                  onMove={() => setMoving(booking)}
                  onRemove={() => setRemoving(booking)}
                />
              ))}
            </ol>
          </section>
        ) : undefined}

        {dangerActions}
      </div>

      {writable ? (
        <AddPlayerDialog
          key={`${addOpen}-${addSlot ?? "none"}`}
          open={addOpen}
          onOpenChange={setAddOpen}
          gameId={game.id}
          spots={openSpots}
          initialSlot={addSlot ?? openSpots[0]?.slotNo}
          players={players}
          allowedCountries={allowedCountries}
          currency={currency}
          onAdded={(name) => {
            setAddOpen(false);
            say(t("ownerGame.add.added", { name }));
          }}
        />
      ) : undefined}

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
                className="w-full justify-start"
                onClick={() => {
                  if (moving !== undefined) {
                    move(moving, spot.slotNo, undefined);
                  }
                }}
              >
                {spot.label}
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
            remove(removing);
          }
        }}
        busy={saving !== undefined}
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

      <p aria-live="polite" className="sr-only" data-testid="owner-live">
        {announcement}
      </p>
    </div>
  );
}

type OwnerPlayerRowProps = {
  readonly booking: OwnerBooking;
  readonly roleShown: string | undefined;
  readonly tools: boolean;
  readonly busy: boolean;
  readonly onMove: () => void;
  readonly onRemove: () => void;
};

/** One booked player: name, Walk-up tag, last 4 digits, role, and Move and Remove (44 targets). */
function OwnerPlayerRow({
  booking,
  roleShown,
  tools,
  busy,
  onMove,
  onRemove,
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
      {tools ? (
        <span className="flex gap-2">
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
        </span>
      ) : undefined}
    </li>
  );
}
