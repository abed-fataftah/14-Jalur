import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { ArrowLeftIcon, MapPinIcon } from "lucide-react";
import { cn } from "cn";
import { Pitch } from "@/components/pitch/pitch";
import { StatusChip } from "@/components/status-chip";
import { buttonVariants } from "@/components/ui/button";
import { getGame, type GameView } from "@/features/games/queries";
import { gameIdSchema } from "@/features/games/schemas";
import { holdsPower } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { getClubSettings } from "@/lib/club";
import { dateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import type { PitchSpot } from "@/lib/pitch/types";

/** The game behind an address, or undefined when the id is not a valid id or there is no game. */
async function readGame(gameId: string): Promise<GameView | undefined> {
  return gameIdSchema.safeParse(gameId).success
    ? getGame(await getCaller(), gameId)
    : undefined;
}

export async function generateMetadata({
  params,
}: PageProps<"/g/[gameId]">): Promise<Metadata> {
  const { gameId } = await params;
  const game = await readGame(gameId);
  if (game === undefined) {
    return {};
  }
  const [{ timeZone, currency }, locale, t] = await Promise.all([
    getClubSettings(),
    getLocale(),
    getTranslations("game"),
  ]);
  const words = dateWords(game.startsAt, timeZone, locale);
  return {
    title: t("metaTitle", {
      name: game.name,
      weekday: words.weekdayLong,
      time: words.time,
    }),
    description: t("metaDescription", {
      n: game.spotsLeft,
      price: formatMoney(game.priceSen, currency, locale),
      field: game.field.name,
    }),
  };
}

// The game page, read only (spec 0005, AC-13; pages/game.md). Public. Booking
// a spot, the player list and live updates arrive with feature 7.
export default async function GamePage({ params }: PageProps<"/g/[gameId]">) {
  const { gameId } = await params;
  const game = await readGame(gameId);
  if (game === undefined) {
    notFound();
  }

  const [caller, { timeZone, currency }, locale, t] = await Promise.all([
    getCaller(),
    getClubSettings(),
    getLocale(),
    getTranslations("game"),
  ]);
  const words = dateWords(game.startsAt, timeZone, locale);
  const started = game.started;
  const cancelled = game.status === "cancelled";
  const readOnlyLine = cancelled
    ? t("cancelled")
    : started || game.status === "closed"
      ? t("started")
      : undefined;
  const canManage = caller.kind === "person" && holdsPower(caller, "games");
  const spots: readonly PitchSpot[] = game.spots.map((spot) => ({
    slotNo: spot.slotNo,
    role: spot.role,
    status: spot.taken ? "taken" : "open",
    player: undefined,
  }));

  return (
    <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[280px_minmax(0,1fr)] lg:items-start lg:gap-8 xl:grid-cols-[320px_minmax(0,1fr)]">
      <div className="flex flex-col gap-5">
        <Link
          href="/"
          className="inline-flex min-h-11 items-center gap-2 self-start text-text-muted hover:text-text"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-5" />
          {t("back")}
        </Link>

        <div className="flex flex-col gap-2">
          <h1 className="type-title text-balance md:type-display">
            {game.name}
          </h1>
          <p className="text-text-muted">
            {t("when", {
              weekday: words.weekdayShort,
              day: words.day,
              month: words.monthShort,
              time: words.time,
              minutes: game.durationMinutes,
            })}
          </p>
          <p className="flex flex-col">
            <span className="font-semibold">{game.field.name}</span>
            {game.field.address === undefined ? undefined : (
              <span className="text-text-muted type-small">
                {game.field.address}
              </span>
            )}
          </p>
          {game.field.mapUrl === undefined ? undefined : (
            <a
              href={game.field.mapUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-2 self-start underline underline-offset-4 hover:text-highlight"
            >
              <MapPinIcon aria-hidden="true" className="size-5" />
              {t("map")}
            </a>
          )}
        </div>

        {readOnlyLine === undefined ? undefined : (
          <div className="flex flex-col items-start gap-2">
            {cancelled ? <StatusChip kind="cancelled" /> : undefined}
            <p>{readOnlyLine}</p>
          </div>
        )}

        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-1">
          {cancelled ? undefined : (
            <div className="flex min-w-0 flex-col gap-1 rounded-md bg-surface-2 p-4">
              <dt className="order-2 text-text-muted type-small">
                {t("spotsLeftOf", { limit: game.playerLimit })}
              </dt>
              <dd className="order-1 text-highlight type-number tabular-nums">
                {game.spotsLeft === 0 ? t("full") : game.spotsLeft}
              </dd>
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-1 rounded-md bg-surface-2 p-4">
            <dt className="order-2 text-text-muted type-small">
              {t("perPlayer")}
            </dt>
            <dd className="order-1 break-words tabular-nums type-h2 md:type-number">
              {formatMoney(game.priceSen, currency, locale)}
            </dd>
          </div>
        </dl>

        <div className="flex flex-col gap-1">
          <p className="type-label">
            {t(game.positionsMatter ? "formation" : "formationAny", {
              formation: game.formation,
            })}
          </p>
          <p className="text-text-muted type-small">{t("teamsOnTheDay")}</p>
        </div>

        {canManage ? (
          <Link
            href={`/admin/games/${game.id}`}
            className={cn(
              buttonVariants({ variant: "secondary" }),
              "self-start",
            )}
          >
            {t("manage")}
          </Link>
        ) : undefined}
      </div>

      <div className={cn("min-w-0", cancelled && "opacity-40")}>
        <Pitch
          mode="two-sides"
          tilted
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
    </div>
  );
}
