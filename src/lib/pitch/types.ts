/** The position a spot is for. The same words as spots.role in spec 0002. */
export type SpotRole = "keeper" | "defender" | "midfielder" | "forward" | "any";

/** The position a line of outfield players plays. */
export type LineRole = Exclude<SpotRole, "any">;

/** Two sides facing each other (social games) or one team (the team lineup). */
export type PitchMode = "two-sides" | "one-team";

/** Where a slot sits: a point on the pitch in percent, or a place on the bench. */
export type SpotPosition =
  | {
      readonly slotNo: number;
      readonly place: "pitch";
      readonly xPct: number;
      readonly yPct: number;
      readonly lineRole: LineRole;
    }
  | {
      readonly slotNo: number;
      readonly place: "bench";
      readonly benchIndex: number;
    };

/** The card's look follows the screen: gold in social games, kit on the team side. */
export type CardSkin = "gold" | "kit";
export type CardSize = "compact" | "medium" | "full";
export type CardState = "default" | "yours" | "lifted" | "pending" | "failed";

export type PitchPlayer = {
  readonly name: string;
  readonly photoUrl: string | undefined;
  readonly state: CardState;
  /** The gold sweep runs once: the booking just saved (spec 0006, AC-2). */
  readonly sweep?: boolean;
  /** Stays the same while the booking moves, so the card glides to its new spot. */
  readonly key?: string;
};

/** How an empty place on the pitch is drawn. */
export type SpotStatus =
  "open" | "closed" | "taken" | "held" | "offered" | "offered-you";

export type PitchSpot = {
  readonly slotNo: number;
  readonly role: SpotRole;
  /**
   * taken: booked, drawn without a name (the read only game page, spec 0005).
   * held: a keeper spot held for keepers until a set time (spec 0006, AC-4).
   * offered: kept for someone on the waitlist. offered-you: kept for you
   * (spec 0010, AC-5, AC-27).
   */
  readonly status: SpotStatus;
  readonly player: PitchPlayer | undefined;
  /** With status held: when it opens to everyone, in club time, like "Sat 9:00 PM". */
  readonly heldUntil?: string;
  /** With status offered, admins only: who it is offered to. The spot is then a button. */
  readonly offeredTo?: string;
};
