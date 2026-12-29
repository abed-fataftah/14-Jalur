import { useTranslations } from "next-intl";
import { HourglassIcon, LockIcon } from "lucide-react";
import { cn } from "cn";
import type { SpotRole, SpotStatus } from "@/lib/pitch/types";
import type { GrowsFrom } from "./player-card";

type SpotProps = {
  readonly slotNo: number;
  readonly spotRole: SpotRole;
  readonly size: "compact" | "medium";
  /** Only with size compact: the spot turns medium size from this width. */
  readonly growsFrom?: GrowsFrom;
  /** False in an any spot game: the label is a plus only. */
  readonly positionsMatter: boolean;
  /**
   * taken: someone holds it, shown with no name. held: kept for keepers for
   * now. offered: kept for someone on the waitlist. offered-you: kept for you.
   */
  readonly status: SpotStatus;
  /** With status held: when it opens to everyone, like "Sat 9:00 PM". */
  readonly heldUntil?: string;
  /** With status offered, admins only: the name, which makes the spot a button. */
  readonly offeredTo?: string;
  /** The spot the player has picked as the target. */
  readonly selected: boolean;
  /** Given: an open spot is a button. Not given: a still picture. */
  readonly onPick: ((slotNo: number) => void) | undefined;
};

const BOX: Readonly<Record<string, string>> = {
  compact: "h-[70px] w-[52px]",
  medium: "h-[84px] w-[62px]",
  "compact-md": "h-[70px] w-[52px] md:h-[84px] md:w-[62px]",
  "compact-lg": "h-[70px] w-[52px] lg:h-[84px] lg:w-[62px]",
};

/**
 * A place on the pitch with nobody in it, the size of the card it would hold.
 * Open: dashed white outline and the short position ("+ DEF"), or a plus only
 * when positions do not matter. Selected: the yellow target. Closed: not a
 * button, it just says Closed. Taken: a filled white chip that says Taken,
 * with no name, until booking cards arrive (feature 7). Offered: quiet, kept
 * for someone on the waitlist; offered to you, it glows and a tap takes it.
 */
export function Spot({
  slotNo,
  spotRole,
  size,
  growsFrom,
  positionsMatter,
  status,
  heldUntil,
  offeredTo,
  selected,
  onPick,
}: SpotProps) {
  const t = useTranslations();
  const box =
    BOX[
      size === "compact" && growsFrom !== undefined
        ? `compact-${growsFrom}`
        : size
    ];
  const base =
    "flex flex-none items-center justify-center rounded-sm border-2 text-center leading-tight font-semibold";

  if (status === "closed") {
    return (
      <span
        className={cn(
          base,
          box,
          "border-(--j-kit-white)/35 bg-(--j-spot-chip) text-xs text-pitch-line",
        )}
      >
        {t("spot.closed")}
      </span>
    );
  }

  if (status === "held") {
    // Locked: a still picture, never a button, with the time it opens.
    return (
      <span
        role="img"
        aria-label={t("game.heldLabel", { when: heldUntil ?? "" })}
        title={t("game.keepersUntil", { when: heldUntil ?? "" })}
        className={cn(
          base,
          box,
          "flex-col gap-0.5 border-dashed border-(--j-kit-white)/50 bg-(--j-spot-chip) text-[11px] text-pitch-line",
        )}
      >
        <LockIcon aria-hidden="true" className="size-3.5" />
        <span aria-hidden="true">{t("role.short.keeper")}</span>
      </span>
    );
  }

  if (status === "offered") {
    const quiet = cn(
      base,
      box,
      "flex-col gap-0.5 border-dotted border-(--j-kit-white)/50 bg-(--j-spot-chip) text-[11px] text-pitch-line",
    );
    const inside = (
      <>
        <HourglassIcon aria-hidden="true" className="size-3.5" />
        <span aria-hidden="true">{t("spot.offered")}</span>
      </>
    );
    return offeredTo === undefined || onPick === undefined ? (
      <span
        role="img"
        aria-label={
          offeredTo === undefined
            ? t("spot.offeredLabel")
            : t("spot.offeredToStill", { name: offeredTo })
        }
        className={quiet}
      >
        {inside}
      </span>
    ) : (
      <button
        type="button"
        aria-label={t("spot.offeredToLabel", { name: offeredTo })}
        aria-pressed={selected}
        onClick={() => onPick(slotNo)}
        className={cn(quiet, "cursor-pointer hover:border-solid")}
      >
        {inside}
      </button>
    );
  }

  if (status === "offered-you") {
    const label =
      positionsMatter && spotRole !== "any"
        ? t("spot.forYouLabel", { role: t(`role.${spotRole}`) })
        : t("spot.forYouLabelAny");
    const glow = cn(
      base,
      box,
      "border-solid border-highlight bg-highlight/25 text-[13px] text-(--j-kit-white) shadow-[0_0_18px_var(--j-highlight)]",
    );
    return onPick === undefined ? (
      <span role="img" aria-label={label} className={glow}>
        <span aria-hidden="true">{t("spot.forYou")}</span>
      </span>
    ) : (
      <button
        type="button"
        aria-label={label}
        onClick={() => onPick(slotNo)}
        className={cn(glow, "cursor-pointer hover:bg-highlight/40")}
      >
        <span aria-hidden="true">{t("spot.forYou")}</span>
      </button>
    );
  }

  if (status === "taken") {
    const named = positionsMatter && spotRole !== "any";
    return (
      <span
        role="img"
        aria-label={
          named
            ? t("spot.takenRoleLabel", { role: t(`role.${spotRole}`) })
            : t("spot.takenLabel")
        }
        className={cn(
          base,
          box,
          "border-solid border-(--j-kit-white) bg-(--j-kit-white) text-xs text-(--j-kit-ink)",
        )}
      >
        <span aria-hidden="true">{t("spot.taken")}</span>
      </span>
    );
  }

  // Positions matter: "+ GK" and so on, and "+ ANY" for a spot open to all.
  const named = positionsMatter && spotRole !== "any";
  const role = t(`role.${spotRole}`);
  const short = t(`role.short.${spotRole}`);
  const text = positionsMatter
    ? t("spot.open", { roleShort: short })
    : t("spot.openAny");
  // The name starts with what the spot shows (WCAG 2.5.3): "+ DEF" is named
  // "+ DEF, open Defender spot. Book it". A lone "+" (any spot game) keeps
  // "Open spot. Book it", since a sign is not a word to say.
  const buttonLabel = named
    ? t("spot.openLabel", { shown: text, role })
    : positionsMatter
      ? t("spot.openLabelAnyShown", { shown: text })
      : t("spot.openLabelAny");
  const stillLabel = named
    ? t("spot.openStill", { shown: text, role })
    : positionsMatter
      ? t("spot.openStillAnyShown", { shown: text })
      : t("spot.openStillAny");
  const look = cn(
    base,
    box,
    "text-[13px] text-(--j-kit-white)",
    selected
      ? "border-solid border-highlight bg-highlight/25"
      : "border-dashed border-(--j-kit-white) bg-(--j-spot-chip)",
  );

  if (onPick === undefined) {
    return (
      <span role="img" aria-label={stillLabel} className={look}>
        <span aria-hidden="true">{text}</span>
      </span>
    );
  }

  return (
    <button
      type="button"
      aria-label={buttonLabel}
      aria-pressed={selected}
      onClick={() => onPick(slotNo)}
      className={cn(
        look,
        "cursor-pointer transition-[border-color,background-color] duration-(--dur-fast-1) ease-(--ease-standard) hover:border-solid focus-visible:border-solid",
      )}
    >
      <span aria-hidden="true">{text}</span>
    </button>
  );
}
