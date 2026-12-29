import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { GameForm } from "@/features/games/components/game-form";
import { getGameForEdit, listFields } from "@/features/games/queries";
import { DEFAULT_HOLD_MINUTES, gameIdSchema } from "@/features/games/schemas";
import { adminGate } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";
import { localParts } from "@/lib/game-time";
import { senToRinggitText } from "@/lib/money";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("gameForm");
  return { title: t("edit"), robots: { index: false, follow: false } };
}

// Edit game (spec 0005, AC-6, AC-10; pages/game-form.md). Only an open game
// before kickoff can be edited: anything else goes back to the owner view.
export default async function EditGamePage({
  params,
}: PageProps<"/admin/games/[gameId]/edit">) {
  const { gameId } = await params;
  const caller = await getCaller();
  const gate = adminGate(caller, `/admin/games/${gameId}/edit`, "games");
  if (gate.kind === "signIn") {
    redirect(gate.to);
  }
  if (gate.kind === "noAccess") {
    return (
      <SupportScreen
        kind="noAccess"
        viewer={toViewer(caller)}
        onRetry={undefined}
      />
    );
  }
  if (!gameIdSchema.safeParse(gameId).success) {
    notFound();
  }

  const [game, fields, { timeZone }] = await Promise.all([
    getGameForEdit(gate.caller, gameId),
    listFields(gate.caller),
    getClubSettings(),
  ]);
  if (game === undefined) {
    notFound();
  }
  if (game.status !== "open" || game.started) {
    redirect(`/admin/games/${gameId}`);
  }

  // A field archived since keeps showing for the game that uses it.
  const options = fields.some((field) => field.id === game.fieldId)
    ? fields
    : [...fields, { id: game.fieldId, name: game.field.name }];

  // A new version (someone else saved, then Reload) starts the form afresh.
  return (
    <GameForm
      key={game.version}
      mode={{
        kind: "edit",
        gameId,
        version: game.version,
        bookedCount: game.bookedCount,
        seriesRunning: game.series?.running === true,
        booked: game.booked,
        cutoffPassed: game.cutoffPassed,
      }}
      fields={options}
      today={localParts(new Date(), timeZone).date}
      cancelHref={`/admin/games/${gameId}`}
      initial={{
        name: game.typedName ?? "",
        fieldId: game.fieldId,
        localDate: game.localDate,
        localStart: game.localStart,
        durationMinutes: game.durationMinutes,
        playersPerSide: game.playersPerSide,
        formation: game.formation,
        playerLimit: game.playerLimit,
        price: senToRinggitText(game.priceSen),
        fieldCost:
          game.fieldCostSen === undefined
            ? ""
            : senToRinggitText(game.fieldCostSen),
        positionsMatter: game.positionsMatter,
        keepersOpenHours: game.keepersOpenHours,
        repeatWeekly: game.series?.running === true,
        paymentTiming: game.paymentTiming,
        holdMinutes: game.holdMinutes ?? DEFAULT_HOLD_MINUTES,
        cancelHours: game.cancelHours,
      }}
    />
  );
}
