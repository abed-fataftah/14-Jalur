import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { RepeatIcon } from "lucide-react";
import { SupportScreen } from "@/components/shell/support-screen";
import { StatusChip } from "@/components/status-chip";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  OwnerGameDangerActions,
  OwnerGameTopActions,
} from "@/features/games/components/owner-game-actions";
import { ActivitySection } from "@/features/activity/components/activity-section";
import { OwnerGameBooking } from "@/features/booking/components/owner-game-booking";
import { StopGame } from "@/features/cancellations/components/stop-game";
import { listBookablePlayers } from "@/features/booking/queries";
import { getGame, getOwnerGame } from "@/features/games/queries";
import { GamePayBoard } from "@/features/payments/components/game-pay-board";
import { RemindUnpaid } from "@/features/notices/components/remind-unpaid";
import { gameIdSchema } from "@/features/games/schemas";
import { adminGate, holdsPower } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";
import { publicEnv } from "@/lib/env";
import { dateWords } from "@/lib/game-time";
import { getSignInSettings } from "@/features/sign-in/queries";
import { formatMoney } from "@/lib/money";

export async function generateMetadata({
  params,
}: PageProps<"/admin/games/[gameId]">): Promise<Metadata> {
  const { gameId } = await params;
  const game = gameIdSchema.safeParse(gameId).success
    ? await getOwnerGame(await getCaller(), gameId)
    : undefined;
  return {
    title: game?.name,
    robots: { index: false, follow: false },
  };
}

// The owner game view (spec 0005 AC-14, spec 0006 AC-12 to AC-15;
// pages/owner-game.md): the details, the live flat pitch, the booked count
// and the full list. Booking tools for the bookings power, Edit and Cancel
// for the games power, and the waitlist (spec 0010, AC-17 to AC-21). The paid and unpaid board (spec 0008, AC-17) for the
// payments and cash powers; a helper with only those sees the game's name
// and time with the board. Remind unpaid sits beside the board (spec 0009,
// AC-12) for the owner and helpers with payments.
export default async function OwnerGamePage({
  params,
}: PageProps<"/admin/games/[gameId]">) {
  const { gameId } = await params;
  const caller = await getCaller();
  const gate = adminGate(caller, `/admin/games/${gameId}`, [
    "games",
    "bookings",
    "payments",
    "cash",
  ]);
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

  const [game, { timeZone, currency }, locale, t, tGame, tStop] =
    await Promise.all([
      getOwnerGame(gate.caller, gameId),
      getClubSettings(),
      getLocale(),
      getTranslations("ownerGame"),
      getTranslations("game"),
      getTranslations("cancellations.stop"),
    ]);
  if (game === undefined) {
    if (
      !holdsPower(gate.caller, "payments") &&
      !holdsPower(gate.caller, "cash")
    ) {
      notFound();
    }
    const plain = await getGame(gate.caller, gameId);
    if (plain === undefined) {
      notFound();
    }
    const plainWords = dateWords(plain.startsAt, timeZone, locale);
    return (
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h1 className="type-title text-balance md:type-display">
            {plain.name}
          </h1>
          <p className="text-text-muted">
            {tGame("when", {
              weekday: plainWords.weekdayShort,
              day: plainWords.day,
              month: plainWords.monthShort,
              time: plainWords.time,
              minutes: plain.durationMinutes,
            })}
          </p>
        </div>
        <GamePayBoard
          caller={gate.caller}
          gameId={plain.id}
          cancelled={plain.status === "cancelled"}
          action={
            plain.status === "cancelled" ? undefined : (
              <RemindUnpaid caller={gate.caller} gameId={plain.id} />
            )
          }
        />
      </div>
    );
  }

  const [players, settings] = game.canBook
    ? await Promise.all([
        listBookablePlayers(gate.caller),
        getSignInSettings(gate.caller),
      ])
    : [[], { allowedCountries: [] }];
  const words = dateWords(game.startsAt, timeZone, locale);
  const cancelled = game.status === "cancelled";
  const started = game.started;
  const changeable = game.status === "open" && !started;
  const seriesRunning = game.series?.running === true;
  const gameUrl = new URL(
    `/g/${game.id}`,
    publicEnv.NEXT_PUBLIC_SITE_URL,
  ).toString();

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
            changeable={changeable && game.canEdit}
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

      {game.stoppedPriceSen !== undefined || game.canStop ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-hairline bg-surface-1 p-4">
          {game.stoppedPriceSen === undefined ? undefined : (
            <p role="status" className="font-semibold">
              {tStop("banner", {
                price: formatMoney(game.stoppedPriceSen, currency, locale),
              })}
            </p>
          )}
          {game.canStop ? (
            <StopGame
              gameId={game.id}
              version={game.version}
              priceSen={game.priceSen}
              startsAt={game.startsAt}
              durationMinutes={game.durationMinutes}
              stoppedPriceSen={game.stoppedPriceSen}
              currency={currency}
            />
          ) : undefined}
        </div>
      ) : undefined}

      <OwnerGameBooking
        game={game}
        players={players}
        allowedCountries={settings.allowedCountries}
        currency={currency}
        timeZone={timeZone}
        mayLetOff={holdsPower(gate.caller, "payments")}
        dangerActions={
          game.canEdit ? (
            <OwnerGameDangerActions
              gameId={game.id}
              bookedCount={game.bookedCount}
              changeable={changeable}
              cancelled={cancelled}
              seriesRunning={seriesRunning}
            />
          ) : undefined
        }
      />

      <GamePayBoard
        caller={gate.caller}
        gameId={game.id}
        cancelled={cancelled}
        action={
          cancelled ? undefined : (
            <RemindUnpaid caller={gate.caller} gameId={game.id} />
          )
        }
      />

      <ActivitySection
        caller={gate.caller}
        filter={{ gameId: game.id }}
        showGame={false}
      />
    </div>
  );
}
