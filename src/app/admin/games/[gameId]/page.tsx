import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { RepeatIcon } from "lucide-react";
import { cn } from "cn";
import { Pitch } from "@/components/pitch/pitch";
import { SupportScreen } from "@/components/shell/support-screen";
import { StatusChip } from "@/components/status-chip";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  OwnerGameDangerActions,
  OwnerGameTopActions,
} from "@/features/games/components/owner-game-actions";
import { getGameForEdit } from "@/features/games/queries";
import { gameIdSchema } from "@/features/games/schemas";
import { adminGate } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";
import { publicEnv } from "@/lib/env";
import { dateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import type { PitchSpot } from "@/lib/pitch/types";

export async function generateMetadata({
  params,
}: PageProps<"/admin/games/[gameId]">): Promise<Metadata> {
  const { gameId } = await params;
  const game = gameIdSchema.safeParse(gameId).success
    ? await getGameForEdit(await getCaller(), gameId)
    : undefined;
  return {
    title: game?.name,
    robots: { index: false, follow: false },
  };
}

// The owner game view, slim (spec 0005, AC-14; pages/owner-game.md): the
// details, the flat pitch, the booked count, Copy link, Edit and Cancel. The
// players list tools and the live listen arrive with feature 7.
export default async function OwnerGamePage({
  params,
}: PageProps<"/admin/games/[gameId]">) {
  const { gameId } = await params;
  const caller = await getCaller();
  const gate = adminGate(caller, `/admin/games/${gameId}`, "games");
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

  const [game, { timeZone, currency }, locale, t, tGame] = await Promise.all([
    getGameForEdit(gate.caller, gameId),
    getClubSettings(),
    getLocale(),
    getTranslations("ownerGame"),
    getTranslations("game"),
  ]);
  if (game === undefined) {
    notFound();
  }

  const words = dateWords(game.startsAt, timeZone, locale);
  const cancelled = game.status === "cancelled";
  const started = game.started;
  const changeable = game.status === "open" && !started;
  const seriesRunning = game.series?.running === true;
  const gameUrl = new URL(
    `/g/${game.id}`,
    publicEnv.NEXT_PUBLIC_SITE_URL,
  ).toString();
  const spots: readonly PitchSpot[] = game.spots.map((spot) => ({
    slotNo: spot.slotNo,
    role: spot.role,
    status: spot.taken ? "taken" : "open",
    player: undefined,
  }));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex flex-col gap-2">
          <h1 className="type-title text-balance md:type-display">
            {game.name}
          </h1>
          <p className="text-text-muted">
            {tGame("when", {
              weekday: words.weekdayShort,
              day: words.day,
              month: words.monthShort,
              time: words.time,
              minutes: game.durationMinutes,
            })}
          </p>
          <p className="text-text-muted">
            {[
              game.field.name,
              formatMoney(game.priceSen, currency, locale),
            ].join(" · ")}
          </p>
          <div className="flex flex-wrap gap-2">
            {cancelled ? <StatusChip kind="cancelled" /> : undefined}
            {seriesRunning ? (
              <Badge variant="neutral">
                <RepeatIcon aria-hidden="true" />
                {t("weekly")}
              </Badge>
            ) : undefined}
          </div>
        </div>
        {cancelled ? undefined : (
          <OwnerGameTopActions
            gameId={game.id}
            gameUrl={gameUrl}
            changeable={changeable}
          />
        )}
      </div>

      {cancelled ? (
        <div
          role="status"
          className="flex flex-col items-start gap-3 rounded-lg border border-danger bg-surface-1 p-4"
        >
          <p className="font-semibold">{t("cancelledBanner")}</p>
          <Link
            href={`/g/${game.id}`}
            className={buttonVariants({ variant: "secondary" })}
          >
            {t("viewAsPlayer")}
          </Link>
        </div>
      ) : undefined}

      {!cancelled && !changeable ? (
        <p role="status" className="text-text-muted">
          {t("past")}
        </p>
      ) : undefined}

      <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1fr)_300px] lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className={cn("min-w-0", cancelled && "opacity-60")}>
          <Pitch
            mode="two-sides"
            tilted={false}
            skin="gold"
            formation={game.formation}
            playersPerSide={game.playersPerSide}
            positionsMatter={game.positionsMatter}
            spots={spots}
            selectedSlotNo={undefined}
            onPickSpot={undefined}
            onPickCard={undefined}
          />
        </div>

        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-3 rounded-lg border border-hairline bg-surface-1 p-4">
            <Progress
              value={game.bookedCount}
              max={game.playerLimit}
              aria-label={t("booked", {
                n: game.bookedCount,
                limit: game.playerLimit,
              })}
            >
              <span className="w-full tabular-nums type-h3">
                {t("booked", { n: game.bookedCount, limit: game.playerLimit })}
              </span>
            </Progress>
            {game.bookedCount === 0 && !cancelled ? (
              <p className="text-text-muted type-small">{t("empty")}</p>
            ) : undefined}
          </div>

          <OwnerGameDangerActions
            gameId={game.id}
            bookedCount={game.bookedCount}
            changeable={changeable}
            cancelled={cancelled}
            seriesRunning={seriesRunning}
          />
        </div>
      </div>
    </div>
  );
}
