"use client";

import { useTranslations } from "next-intl";
import type { ActivityPerson } from "../queries";
import type { ActivityChange } from "../schemas";

/** Puts a change into one sentence. */
export type SentenceOf = (
  change: ActivityChange | undefined,
  people: readonly ActivityPerson[],
) => string;

/**
 * The one place a recorded change becomes words (spec 0007, AC-4): the
 * action and its shapes, with names read at display time. A change that
 * can't be shown reads "A change that can not be shown".
 */
export function useActivitySentence(): SentenceOf {
  const t = useTranslations("activity");

  const sentence: SentenceOf = (change, people) => {
    if (change === undefined) {
      return t("unreadable");
    }
    const name = people[0]?.name ?? t("someone");
    switch (change.action) {
      case "booking_placed":
        return t(
          change.walkUpCreated
            ? "sentence.booking_placed.walkUp"
            : "sentence.booking_placed.member",
          { name, slot: change.slotNo },
        );
      case "booking_moved":
        return t("sentence.booking_moved", {
          name,
          from: change.fromSlot,
          to: change.toSlot,
        });
      case "booking_swapped": {
        // The booking's person held slotNo; the other person otherSlotNo.
        const other = people.find(
          (person) => person.personId === change.otherPersonId,
        );
        const mover = people.find(
          (person) => person.personId !== change.otherPersonId,
        );
        return t("sentence.booking_swapped", {
          name: mover?.name ?? t("someone"),
          slot: change.slotNo,
          other: other?.name ?? t("someone"),
          otherSlot: change.otherSlotNo,
        });
      }
      case "booking_ended":
        return t(`sentence.booking_ended.${change.status}`, {
          name,
          slot: change.slotNo,
        });
      case "undo":
        return t("undoOf", { sentence: sentence(change.original, people) });
    }
  };

  return sentence;
}

type ActivitySentenceProps = {
  readonly change: ActivityChange | undefined;
  readonly people: readonly ActivityPerson[];
};

/** One recorded change as a sentence. */
export function ActivitySentence({ change, people }: ActivitySentenceProps) {
  const sentence = useActivitySentence();
  return <>{sentence(change, people)}</>;
}
