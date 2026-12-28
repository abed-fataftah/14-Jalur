import type { Caller } from "@/lib/auth/caller";
import { getClubSettings } from "@/lib/club";
import { unpaidReminderState } from "../queries";
import { RemindUnpaidButton } from "./remind-unpaid-button";

type RemindUnpaidProps = {
  readonly caller: Caller;
  readonly gameId: string;
};

/**
 * Remind unpaid for one game (spec 0009, AC-12), for the owner and helpers
 * with payments. Nothing for anyone else.
 */
export async function RemindUnpaid({ caller, gameId }: RemindUnpaidProps) {
  const [state, { timeZone }] = await Promise.all([
    unpaidReminderState(caller, gameId),
    getClubSettings(),
  ]);
  if (state === undefined) {
    return undefined;
  }
  return (
    <RemindUnpaidButton gameId={gameId} state={state} timeZone={timeZone} />
  );
}
