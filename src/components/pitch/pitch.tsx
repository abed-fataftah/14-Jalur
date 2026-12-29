"use client";

import type { CSSProperties, ReactNode } from "react";
import { useTranslations } from "next-intl";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cn } from "cn";
import { LAYOUT_SPRING, tokenTween } from "@/lib/motion-tokens";
import { resolveLines } from "@/lib/pitch/formations";
import { spotPositions } from "@/lib/pitch/positions";
import { projectSpot } from "@/lib/pitch/project";
import type {
  CardSkin,
  PitchMode,
  PitchSpot,
  SpotPosition,
} from "@/lib/pitch/types";
import { BenchRow } from "./bench-row";
import { PlayerCard, type GrowsFrom } from "./player-card";
import { Spot } from "./spot";

type PitchProps = {
  readonly mode: PitchMode;
  /** Tilted from 1024 wide (the player game page). Flat everywhere else. */
  readonly tilted: boolean;
  readonly skin: CardSkin;
  readonly formation: string | undefined;
  readonly playersPerSide: number;
  readonly positionsMatter: boolean;
  readonly spots: readonly PitchSpot[];
  readonly selectedSlotNo: number | undefined;
  /** Not given: open spots are a still picture, not buttons. */
  readonly onPickSpot: ((slotNo: number) => void) | undefined;
  /** Not given: cards are a still picture, not buttons. */
  readonly onPickCard: ((slotNo: number) => void) | undefined;
  /** Wraps a card as drawn, for example to make your own card draggable. */
  readonly renderCard?: (spot: PitchSpot, card: ReactNode) => ReactNode;
};

// Plane sizes from pages/game.md and pages/team-lineup.md.
const TILT_LAPTOP = { width: 420, height: 650 }; // 1024 to 1279
const TILT_WIDE = { width: 480, height: 740 }; // 1280 and up
const ROW_HEIGHT = 76;
const MIN_FLAT_HEIGHT = 584;

const px = (value: number): string => `${value.toFixed(2)}px`;

type PlacedStyle = CSSProperties & Record<`--${string}`, string | number>;

/** Where one card or spot sits, for every size, as CSS custom properties. */
function placeStyle(
  position: Extract<SpotPosition, { place: "pitch" }>,
  tilted: boolean,
): PlacedStyle {
  const flat: PlacedStyle = {
    "--x": `${position.xPct}%`,
    "--y": `${position.yPct}%`,
    // The nearer card (larger y) is drawn on top where cards overlap.
    zIndex: Math.round(position.yPct * 10),
  };
  if (!tilted) {
    return flat;
  }
  const laptop = projectSpot(position, TILT_LAPTOP);
  const wide = projectSpot(position, TILT_WIDE);
  return {
    ...flat,
    "--tx1": px(laptop.xPx),
    "--ty1": px(laptop.yPx),
    "--ts1": laptop.scale.toFixed(4),
    "--tx2": px(wide.xPx),
    "--ty2": px(wide.yPx),
    "--ts2": wide.scale.toFixed(4),
  };
}

/**
 * The pitch, in HTML and CSS only. Two sides (social games) or one team (the
 * lineup), flat or tilted. Every card and open spot is one ordered list in
 * slot order inside a region labelled "Pitch", so reading and focus order
 * never follow the tilt. Positions for every width are rendered on the server
 * and chosen by media queries: nothing is measured in the browser.
 */
export function Pitch({
  mode,
  tilted,
  skin,
  formation,
  playersPerSide,
  positionsMatter,
  spots,
  selectedSlotNo,
  onPickSpot,
  onPickCard,
  renderCard,
}: PitchProps) {
  const t = useTranslations("pitch");
  const reduceMotion = useReducedMotion() === true;
  const twoSides = mode === "two-sides";
  const tilt = twoSides && tilted;
  const growsFrom: GrowsFrom = twoSides ? "lg" : "md";
  const lines = resolveLines(formation, playersPerSide);
  const ordered = [...spots].sort((a, b) => a.slotNo - b.slotNo);
  const bySlot = new Map(
    spotPositions(mode, lines, ordered.length).map((position) => [
      position.slotNo,
      position,
    ]),
  );
  const flatHeight = Math.max(
    MIN_FLAT_HEIGHT,
    ROW_HEIGHT * 2 * (1 + lines.length),
  );

  const draw = (spot: PitchSpot): ReactNode => {
    const shownRole =
      positionsMatter && spot.role !== "any" ? spot.role : undefined;
    if (spot.player !== undefined && renderCard !== undefined) {
      const card = (
        <PlayerCard
          skin={skin}
          size="compact"
          growsFrom={growsFrom}
          state={spot.player.state}
          name={spot.player.name}
          spotRole={shownRole}
          photoUrl={spot.player.photoUrl}
          gamesPlayed={undefined}
          className={spot.player.sweep === true ? "gold-sweep" : undefined}
          onSelect={undefined}
        />
      );
      return renderCard(spot, card);
    }
    return spot.player === undefined ? (
      <Spot
        slotNo={spot.slotNo}
        spotRole={spot.role}
        size="compact"
        growsFrom={growsFrom}
        positionsMatter={positionsMatter}
        status={spot.status}
        heldUntil={spot.heldUntil}
        offeredTo={spot.offeredTo}
        selected={selectedSlotNo === spot.slotNo}
        onPick={onPickSpot}
      />
    ) : (
      <PlayerCard
        skin={skin}
        size="compact"
        growsFrom={growsFrom}
        state={spot.player.state}
        name={spot.player.name}
        spotRole={shownRole}
        photoUrl={spot.player.photoUrl}
        gamesPlayed={undefined}
        className={spot.player.sweep === true ? "gold-sweep" : undefined}
        onSelect={
          onPickCard === undefined ? undefined : () => onPickCard(spot.slotNo)
        }
      />
    );
  };

  const onPitch = ordered.flatMap((spot) => {
    const position = bySlot.get(spot.slotNo);
    return position?.place === "pitch" ? [{ spot, position }] : [];
  });
  const bench = ordered
    .filter((spot) => bySlot.get(spot.slotNo)?.place !== "pitch")
    .map((spot) => ({ slotNo: spot.slotNo, node: draw(spot) }));

  return (
    <section
      aria-label={t("label")}
      className="flex w-full flex-col items-center gap-5"
      data-mode={mode}
      data-tilted={tilt ? "" : undefined}
    >
      <div
        className={cn(
          "relative mx-auto w-full",
          twoSides
            ? "h-(--pitch-h) max-w-[480px]"
            : "h-[600px] max-w-[358px] md:h-[680px] md:max-w-[440px]",
          tilt &&
            "lg:h-[700px] lg:w-[480px] lg:max-w-none xl:h-[790px] xl:w-[600px]",
        )}
        style={
          twoSides
            ? ({ "--pitch-h": `${flatHeight}px` } as PlacedStyle)
            : undefined
        }
      >
        <PitchPlane mode={mode} tilted={tilt} />
        <ol className="absolute inset-0 isolate z-(--j-z-pitch-card)">
          {onPitch.map(({ spot, position }) => (
            <li
              key={spot.slotNo}
              className={cn(
                "absolute top-(--y) left-(--x) flex -translate-x-1/2 -translate-y-1/2",
                tilt &&
                  "lg:top-[calc(50%+var(--ty1))] lg:left-[calc(50%+var(--tx1))] lg:scale-(--ts1) xl:top-[calc(50%+var(--ty2))] xl:left-[calc(50%+var(--tx2))] xl:scale-(--ts2)",
              )}
              style={placeStyle(position, tilt)}
              data-slot-no={spot.slotNo}
            >
              <AnimatePresence initial={false} mode="popLayout">
                {spot.player === undefined ? (
                  <motion.span
                    key="spot"
                    className="flex"
                    initial={false}
                    exit={{ opacity: 0, transition: { duration: 0 } }}
                  >
                    {draw(spot)}
                  </motion.span>
                ) : (
                  <motion.span
                    key={`card:${spot.player.key ?? spot.slotNo}`}
                    layoutId={spot.player.key}
                    className="flex"
                    initial={
                      reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9 }
                    }
                    animate={{
                      opacity: 1,
                      scale: 1,
                      transition: reduceMotion
                        ? tokenTween("--dur-mod-1", "--ease-standard")
                        : tokenTween("--dur-mod-2", "--ease-expr-enter"),
                    }}
                    exit={{
                      opacity: 0,
                      transition: reduceMotion
                        ? tokenTween("--dur-mod-1", "--ease-standard")
                        : tokenTween("--dur-mod-1", "--ease-expr-exit"),
                    }}
                    transition={{
                      layout: reduceMotion ? { duration: 0 } : LAYOUT_SPRING,
                    }}
                  >
                    {draw(spot)}
                  </motion.span>
                )}
              </AnimatePresence>
            </li>
          ))}
        </ol>
      </div>
      <BenchRow items={bench} />
    </section>
  );
}

/** The turf, floodlights and lines. Decoration only: hidden from screen readers. */
function PitchPlane({
  mode,
  tilted,
}: {
  readonly mode: PitchMode;
  readonly tilted: boolean;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "absolute inset-0 overflow-hidden rounded-[10px] turf",
        tilted &&
          "lg:inset-auto lg:top-1/2 lg:left-1/2 lg:h-[650px] lg:w-[420px] lg:[transform:translate(-50%,-50%)_perspective(1400px)_rotateX(20deg)] lg:shadow-(--j-shadow-pitch) xl:h-[740px] xl:w-[480px]",
      )}
    >
      <div className="absolute inset-0 flood" />
      <div className="pitch-line inset-3.5 rounded-sm border-2" />
      {mode === "two-sides" ? (
        <>
          <div className="pitch-line top-1/2 right-3.5 left-3.5 border-2 border-x-0 border-b-0" />
          <div className="pitch-line top-1/2 left-1/2 aspect-square w-1/4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2" />
          <div className="pitch-line top-3.5 left-1/2 h-[11%] w-[46%] -translate-x-1/2 border-2 border-t-0" />
          <div className="pitch-line bottom-3.5 left-1/2 h-[11%] w-[46%] -translate-x-1/2 border-2 border-b-0" />
        </>
      ) : (
        <>
          {/* One team: the halfway arc at the top and one box at the bottom. */}
          <div className="pitch-line top-3.5 left-1/2 aspect-[2/1] w-1/4 -translate-x-1/2 rounded-b-full border-2 border-t-0" />
          <div className="pitch-line bottom-3.5 left-1/2 h-[11%] w-[46%] -translate-x-1/2 border-2 border-b-0" />
        </>
      )}
    </div>
  );
}
