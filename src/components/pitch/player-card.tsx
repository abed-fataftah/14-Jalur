import type { CSSProperties } from "react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import type {
  CardSize,
  CardSkin,
  CardState,
  SpotRole,
} from "@/lib/pitch/types";

/** A compact card that becomes medium from this width: md is 768, lg is 1024. */
export type GrowsFrom = "md" | "lg";

type PlayerCardProps = {
  readonly skin: CardSkin;
  readonly size: CardSize;
  /** Only with size compact: the card turns medium from this width, by CSS alone. */
  readonly growsFrom?: GrowsFrom;
  readonly state: CardState;
  readonly name: string;
  /** Undefined in an any spot game: the position is not shown. */
  readonly spotRole: SpotRole | undefined;
  readonly photoUrl: string | undefined;
  /** Undefined until feature 16 counts games: the full card shows a placeholder. */
  readonly gamesPlayed: number | undefined;
  /** Given: the card is a button. Not given: a still picture with the same name. */
  readonly onSelect: (() => void) | undefined;
  readonly className?: string;
  readonly style?: CSSProperties;
};

type Variant = "compact" | "medium" | "full" | "compact-md" | "compact-lg";

type VariantSpec = {
  readonly box: string;
  readonly photo: string;
  readonly figure: string;
  readonly name: string;
  readonly shoulders: string;
  /** Classes that show the state word under the card (medium widths only). */
  readonly stateWord: string | undefined;
};

// Written out in full so Tailwind finds every class. Sizes from design.md
// section 7 and the photo boxes from spec 0003.
const VARIANTS: Readonly<Record<Variant, VariantSpec>> = {
  compact: {
    box: "h-[70px] w-[52px]",
    photo: "h-[33px] w-[44px]",
    figure: "size-[30px]",
    name: "font-display text-[13px] leading-[1.05] font-extrabold",
    shoulders: "h-2.5",
    stateWord: undefined,
  },
  medium: {
    box: "h-[84px] w-[62px]",
    photo: "h-10 w-[54px]",
    figure: "size-9",
    name: "type-card-name",
    shoulders: "h-3",
    stateWord: "block",
  },
  "compact-md": {
    box: "h-[70px] w-[52px] md:h-[84px] md:w-[62px]",
    photo: "h-[33px] w-[44px] md:h-10 md:w-[54px]",
    figure: "size-[30px] md:size-9",
    name: "font-display text-[13px] leading-[1.05] font-extrabold md:text-[14px]",
    shoulders: "h-2.5 md:h-3",
    stateWord: "hidden md:block",
  },
  "compact-lg": {
    box: "h-[70px] w-[52px] lg:h-[84px] lg:w-[62px]",
    photo: "h-[33px] w-[44px] lg:h-10 lg:w-[54px]",
    figure: "size-[30px] lg:size-9",
    name: "font-display text-[13px] leading-[1.05] font-extrabold lg:text-[14px]",
    shoulders: "h-2.5 lg:h-3",
    stateWord: "hidden lg:block",
  },
  full: {
    box: "h-[244px] w-[170px]",
    photo: "h-[104px] w-[146px]",
    figure: "size-[92px]",
    name: "font-display text-[30px] leading-none font-black",
    shoulders: "",
    stateWord: undefined,
  },
};

function variantOf(size: CardSize, growsFrom: GrowsFrom | undefined): Variant {
  if (size !== "compact" || growsFrom === undefined) {
    return size;
  }
  return growsFrom === "md" ? "compact-md" : "compact-lg";
}

// The rim for "yours" (white) and "failed" (danger) is drawn 3 px outside the
// crest, as on the foundation board. The card's own box keeps its size.
const RIM: Readonly<Record<CardState, string | undefined>> = {
  default: undefined,
  yours: "bg-(--j-kit-white)",
  lifted: undefined,
  pending: undefined,
  failed: "bg-danger",
};

/**
 * The player card: the club's one card for a player on a pitch, in the gold
 * skin (social games) or the kit skin (the team side). No rating ever shows.
 * Its accessible name starts with exactly the words it shows, then the full
 * position, so it passes WCAG 2.5.3 (label in name).
 */
export function PlayerCard({
  skin,
  size,
  growsFrom,
  state,
  name,
  spotRole,
  photoUrl,
  gamesPlayed,
  onSelect,
  className,
  style,
}: PlayerCardProps) {
  const t = useTranslations();
  const spec = VARIANTS[variantOf(size, growsFrom)];
  const full = size === "full";
  const gold = skin === "gold";
  const position = spotRole === undefined ? undefined : t(`role.${spotRole}`);
  const stateWord =
    state === "pending"
      ? t("card.pending")
      : state === "failed"
        ? t("card.failed")
        : undefined;
  const short =
    spotRole === undefined ? undefined : t(`role.short.${spotRole}`);
  const games =
    gamesPlayed === undefined
      ? t("card.gamesUnknown")
      : t("card.games", { n: gamesPlayed });
  // The name starts with exactly what the card shows, in the same order
  // (WCAG 2.5.3), so a voice user can say "Hafiz GK". Then the full position.
  // Small card: "Hafiz GK, Keeper". Saving: "Amir MID Saving, Midfielder".
  // Yours: "Your card, Irfan MID, Midfielder". Full: "Danial Forward 12 games".
  const shownCore = full
    ? position === undefined
      ? t("card.nameGames", { name, games })
      : t("card.nameFull", { name, position, games })
    : short === undefined
      ? name
      : t("card.nameTag", { name, short });
  const shown =
    stateWord === undefined
      ? shownCore
      : t("card.withState", { label: shownCore, state: stateWord });
  const withRole =
    !full && position !== undefined
      ? t("card.withRole", { shown, position })
      : shown;
  const label =
    state === "yours" ? t("card.yours", { label: withRole }) : withRole;
  const rim = RIM[state];

  // Each shown word starts with a space, so assistive tech reads "Hafiz GK",
  // not "HafizGK". A space at the start of a line draws nothing.
  const face = (
    <span
      aria-hidden="true"
      className={cn(
        "absolute inset-0 flex flex-col items-center overflow-hidden text-center crest",
        gold
          ? "text-on-gold surface-gold"
          : "bg-(--j-kit-white) text-(--j-kit-ink)",
        state === "failed" && "opacity-80",
        state === "pending" && "opacity-55",
      )}
    >
      {!gold && full ? (
        <span className="flex h-[34px] w-full flex-none justify-center batik">
          <span className="h-3 w-14 rounded-b-[28px] bg-(--j-navy)" />
        </span>
      ) : undefined}
      {!gold && !full ? (
        // Batik shoulders behind the top of the photo, so the small kit card
        // stacks like the gold one and nothing reaches the crest's point.
        <span
          className={cn("absolute inset-x-0 top-0 batik", spec.shoulders)}
        />
      ) : undefined}
      <span
        className={cn(
          "relative block flex-none overflow-hidden surface-photo",
          spec.photo,
          full ? "mt-2" : "mt-1",
        )}
      >
        {photoUrl === undefined ? (
          <FigureStandIn className={spec.figure} />
        ) : (
          <Image
            src={photoUrl}
            alt=""
            fill
            sizes={full ? "146px" : "54px"}
            loading={full ? "eager" : "lazy"}
            unoptimized={photoUrl.endsWith(".svg")}
            className="object-cover"
          />
        )}
      </span>
      {gold && full ? (
        <span className="block h-2.5 w-[146px] flex-none batik" />
      ) : undefined}
      <span
        className={cn(
          "block max-w-full truncate px-1",
          spec.name,
          full ? "mt-1.5" : "mt-0.5",
        )}
      >
        {name}
      </span>
      {full ? (
        <>
          {position === undefined ? undefined : (
            <span
              className={cn(
                "text-sm font-semibold",
                !gold && "text-(--j-kit-muted)",
              )}
            >
              {" "}
              {position}
            </span>
          )}
          <span className="mt-1 font-display text-base leading-none font-extrabold">
            {" "}
            {games}
          </span>
          {stateWord === undefined ? undefined : (
            <span className="mt-1 text-xs font-semibold"> {stateWord}</span>
          )}
        </>
      ) : spotRole === undefined ? undefined : (
        <span className="text-[11px] leading-tight font-semibold">
          {" "}
          {short}
        </span>
      )}
    </span>
  );

  const body = (
    <>
      {rim === undefined ? undefined : (
        <span
          aria-hidden="true"
          className={cn("absolute -inset-[3px] crest", rim)}
        />
      )}
      {face}
      {stateWord !== undefined && spec.stateWord !== undefined ? (
        // The state in words under the card: never shown by fade or colour alone.
        <span
          aria-hidden="true"
          className={cn(
            "absolute top-full left-1/2 mt-1 -translate-x-1/2 rounded-full bg-(--j-spot-chip) px-1.5 py-0.5 text-[11px] leading-none font-semibold whitespace-nowrap",
            spec.stateWord,
            state === "failed" ? "text-danger" : "text-text",
          )}
        >
          {" "}
          {stateWord}
        </span>
      ) : undefined}
    </>
  );

  const outer = cn(
    "relative block flex-none transition-[scale,filter] duration-(--dur-fast-2) ease-(--ease-standard)",
    spec.box,
    state === "lifted"
      ? "scale-[1.08] drop-shadow-(--j-shadow-lift) motion-reduce:scale-100"
      : "drop-shadow-(--j-shadow-card)",
    className,
  );

  if (onSelect !== undefined) {
    return (
      <button
        type="button"
        aria-label={label}
        onClick={onSelect}
        className={cn(outer, "cursor-pointer")}
        style={style}
        data-slot="player-card"
        data-state={state}
      >
        {body}
      </button>
    );
  }

  return (
    <span
      role="img"
      aria-label={label}
      className={outer}
      style={style}
      data-slot="player-card"
      data-state={state}
    >
      {body}
    </span>
  );
}

/** The figure shown when a player has no photo yet. */
function FigureStandIn({ className }: { readonly className: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 40 40"
      className={cn(
        "absolute bottom-0 left-1/2 -translate-x-1/2 fill-(--j-photo-figure)",
        className,
      )}
    >
      <circle cx="20" cy="15" r="8" />
      <path d="M4 40c0-10 7-15 16-15s16 5 16 15z" />
    </svg>
  );
}
