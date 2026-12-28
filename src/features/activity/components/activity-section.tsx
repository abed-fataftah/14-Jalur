import { getTranslations } from "next-intl/server";
import type { PersonCaller } from "@/lib/auth/caller";
import { getClubSettings } from "@/lib/club";
import { listActivity } from "../queries";
import type { ActivityFilter } from "../schemas";
import { ActivityList } from "./activity-list";

type ActivitySectionProps = {
  readonly caller: PersonCaller;
  readonly filter: ActivityFilter;
  /** Leave the game link out where the section already sits on that game. */
  readonly showGame: boolean;
};

/**
 * The Activity section under a game or a player (spec 0007, AC-5): the
 * record filtered to them, with the caller's area rule applied in Postgres.
 */
export async function ActivitySection({
  caller,
  filter,
  showGame,
}: ActivitySectionProps) {
  const [page, { timeZone, currency }, t] = await Promise.all([
    listActivity(caller, filter, undefined),
    getClubSettings(),
    getTranslations("activity"),
  ]);

  return (
    <section aria-labelledby="activity-title" className="flex flex-col gap-2">
      <h2 id="activity-title" className="type-h2">
        {t("title")}
      </h2>
      <ActivityList
        page={page}
        filter={filter}
        timeZone={timeZone}
        currency={currency}
        showGame={showGame}
      />
    </section>
  );
}
