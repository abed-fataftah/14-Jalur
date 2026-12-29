import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { ArrowLeftIcon, MapPinIcon } from "lucide-react";
import { cn } from "cn";
import { StatusChip } from "@/components/status-chip";
import { buttonVariants } from "@/components/ui/button";
import { CountChange } from "@/features/booking/components/count-change";
import {
  GameBooking,
  type LeaveWords,
} from "@/features/booking/components/game-booking";
import { spotFromAddress } from "@/features/booking/schemas";
import {
  HandOverPanel,
  type ReceivedOfferWords,
} from "@/features/cancellations/components/hand-over-panel";
import {
  getHandOver,
  type ReceivedHandover,
} from "@/features/cancellations/queries";
import { getGame, type BookingGameView } from "@/features/games/queries";
import { gameIdSchema } from "@/features/games/schemas";
import { OweBanner } from "@/features/payments/components/owe-banner";
import { PayStateChip } from "@/features/payments/components/pay-state-chip";
import { HoldCountdown } from "@/features/payments/components/hold-countdown";
import { getMyBookingPay, getMyPayStatus } from "@/features/payments/queries";
import { holdsPower } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { getClubSettings } from "@/lib/club";
import { dateWords, type DateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";

/** The game behind an address, or undefined when the id is not a valid id or there is no game. */
async function readGame(gameId: string): Promise<BookingGameView | undefined> {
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

// The game page (spec 0005 AC-13, spec 0006; pages/game.md). Public: anyone
// sees the pitch, price, time, place and open spots. Booking asks for sign in.
export default async function GamePage({
  params,
  searchParams,
}: PageProps<"/g/[gameId]">) {
  const [{ gameId }, query] = await Promise.all([params, searchParams]);
  const game = await readGame(gameId);
  if (game === undefined) {
    notFound();
  }

  const [caller, { timeZone, currency }, locale, t, tPay, tBlocked, tHand] =
    await Promise.all([
      getCaller(),
      getClubSettings(),
      getLocale(),
      getTranslations("game"),
      getTranslations("payments.spot"),
      getTranslations("payments.blocked"),
      getTranslations("cancellations.handOver"),
    ]);
  // The money state of the caller's own booking (spec 0008, AC-8), its pay
  // first hold (AC-32) and whether they may book themselves (AC-38).
  const [myPay, payStatus, handOver] = await Promise.all([
    getMyBookingPay(caller, game.id),
    getMyPayStatus(caller),
    getHandOver(caller, game.id),
  ]);
  const myHold =
    myPay === undefined
      ? undefined
      : payStatus.holds.find((hold) => hold.bookingId === myPay.bookingId);
  // Shown before they drag: a blocked player sees why and can pay first.
  const blockedLine =
    payStatus.blocked && myPay === undefined && game.status === "open"
      ? tBlocked("title", {
          amount: formatMoney(payStatus.owedSen, currency, locale),
        })
      : undefined;
  const words = dateWords(game.startsAt, timeZone, locale);
  // Held keeper spots open to everyone at this time (AC-4), in club time.
  const keepersOpen =
    game.keepersOpenAt === undefined ||
    new Date(game.keepersOpenAt) <= new Date() ||
    game.status !== "open"
      ? undefined
      : dateWords(game.keepersOpenAt, timeZone, locale);
  const keepersUntil =
    keepersOpen === undefined
      ? undefined
      : t("keepersWhen", {
          weekday: keepersOpen.weekdayShort,
          time: keepersOpen.time,
        });
  // The spot a visitor picked before sign in (AC-10). Only for a signed in person.
  const returnSpot =
    caller.kind === "person"
      ? spotFromAddress(query.spot, game.playerLimit)
      : undefined;
  // They pressed Join the waitlist before sign in (spec 0010, AC-3).
  const returnWait = caller.kind === "person" && query.wait === "1";
  const { offer, owedSen } = game.waitlist;
  const offerEnd =
    offer === undefined
      ? undefined
      : dateWords(offer.expiresAt, timeZone, locale);
  const leaveWords = leaveWordsFor(game, {
    when: (at) => t("freeWhen", whenParts(dateWords(at, timeZone, locale))),
    money: (sen) => formatMoney(sen, currency, locale),
    t,
  });
  // Handing a spot to a friend (spec 0011, AC-25, AC-26).
  const received = receivedOfferWords(handOver?.received ?? [], {
    when: (at) => t("freeWhen", whenParts(dateWords(at, timeZone, locale))),
    money: (sen) => formatMoney(sen, currency, locale),
    tHand,
  });
  const started = game.started;
  const cancelled = game.status === "cancelled";
  const readOnlyLine = cancelled
    ? t("cancelled")
    : started || game.status === "closed"
      ? t("started")
      : undefined;
  const canManage =
    caller.kind === "person" &&
    (holdsPower(caller, "games") || holdsPower(caller, "bookings"));

  const intro = (
    <>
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

        <OweBanner caller={caller} />

        {myPay === undefined || myPay.state === "free" ? undefined : (
          <section
            aria-labelledby="my-pay"
            className="flex flex-col gap-3 rounded-md bg-surface-2 p-4"
          >
            <h2 id="my-pay" className="type-label">
              {myPay.droppedLate ? tPay("droppedLate") : tPay("title")}
            </h2>
            <div className="flex flex-wrap items-center gap-3">
              <PayStateChip
                state={myPay.state}
                paidByName={myPay.paidByName}
                rejectReason={myPay.rejectReason}
              />
              {myPay.owedSen > 0 ? (
                <span className="tabular-nums">
                  {tPay("owes", {
                    amount: formatMoney(myPay.owedSen, currency, locale),
                  })}
                </span>
              ) : undefined}
            </div>
            {myHold === undefined ? undefined : (
              <HoldCountdown
                key={`${myHold.holdUntil}:${myHold.secondsLeft}`}
                secondsLeft={myHold.secondsLeft}
              />
            )}
            {myPay.owedSen > 0 && myPay.state !== "proof_sent" ? (
              <Link
                href={`/pay?booking=${myPay.bookingId}`}
                className={cn(
                  buttonVariants({ variant: "secondary" }),
                  "self-start",
                )}
              >
                {myPay.state === "rejected" ? tPay("sendAgain") : tPay("pay")}
              </Link>
            ) : undefined}
          </section>
        )}

        {handOver === undefined || game.status !== "open" ? undefined : (
          <HandOverPanel
            gameId={game.id}
            canOffer={handOver.canOffer}
            offersLeft={handOver.offersLeft}
            sentTo={handOver.sent}
            received={received}
          />
        )}

        {blockedLine === undefined ? undefined : (
          <section
            aria-labelledby="pay-to-book"
            className="flex flex-col gap-3 rounded-lg border border-warning bg-surface-1 p-4"
          >
            <h2 id="pay-to-book" className="font-semibold tabular-nums">
              {blockedLine}
            </h2>
            <p className="text-text-muted type-small">{tBlocked("help")}</p>
            <Link href="/pay" className={cn(buttonVariants(), "self-start")}>
              {tBlocked("pay")}
            </Link>
          </section>
        )}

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
                <CountChange
                  value={
                    game.spotsLeft === 0 ? t("full") : String(game.spotsLeft)
                  }
                />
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
          {keepersUntil === undefined ? undefined : (
            <p className="text-text-muted type-small">
              {t("keepersUntilLong", { when: keepersUntil })}
            </p>
          )}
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
    </>
  );

  return (
    <GameBooking
      game={game}
      intro={intro}
      keepersUntil={keepersUntil}
      returnSpot={returnSpot}
      returnWait={returnWait}
      waitlistWords={{
        offerPrice:
          offer === undefined
            ? ""
            : formatMoney(offer.priceSen, currency, locale),
        offerUntil:
          offerEnd === undefined
            ? ""
            : t("keepersWhen", {
                weekday: offerEnd.weekdayShort,
                time: offerEnd.time,
              }),
        owed:
          owedSen === undefined
            ? undefined
            : formatMoney(owedSen, currency, locale),
      }}
      leaveWords={leaveWords}
    />
  );
}

function whenParts(words: DateWords) {
  return {
    weekday: words.weekdayShort,
    day: words.day,
    month: words.monthShort,
    time: words.time,
  };
}

type LeaveTools = {
  readonly when: (at: string) => string;
  readonly money: (sen: number) => string;
  readonly t: Awaited<ReturnType<typeof getTranslations<"game">>>;
};

/**
 * The leaving lines for this caller (spec 0011, AC-2, AC-4): the exact free
 * until time before booking and on the booking, left out once it has passed
 * and on a free game, and what a late drop would owe under the club's rule.
 */
function leaveWordsFor(
  game: BookingGameView,
  { when, money, t }: LeaveTools,
): LeaveWords {
  const terms = game.leave;
  const mine = terms?.mine;
  const now = Date.now();
  const ahead = (at: string): boolean => new Date(at).getTime() > now;
  const ifBooked = terms?.freeUntilIfBooked;
  const beforeBooking =
    terms === undefined || game.priceSen === 0
      ? undefined
      : ifBooked === undefined
        ? t("freeAfterBooking")
        : ahead(ifBooked)
          ? t("freeUntil", { when: when(ifBooked) })
          : undefined;
  const onBooking =
    mine === undefined ||
    mine.chargedSen === 0 ||
    mine.late ||
    !ahead(mine.freeUntil)
      ? undefined
      : t("freeUntil", { when: when(mine.freeUntil) });
  const owes = mine?.lateOwesSen ?? 0;
  const oweLine =
    owes === 0 || terms === undefined
      ? t("lateNothing")
      : t(`lateOwes.${terms.lateRule}`, {
          amount: money(owes),
          percent: terms.latePartPercent,
        });
  return {
    beforeBooking,
    onBooking,
    late: mine?.late === true,
    freeBody:
      onBooking === undefined || mine === undefined
        ? t("leaveConfirmBody")
        : t("leaveConfirmBodyUntil", { when: when(mine.freeUntil) }),
    lateBody: `${oweLine} ${t("lateSpotGoes")}`,
    leftLate:
      owes === 0 ? t("leftLateFree") : t("leftLate", { amount: money(owes) }),
  };
}

type OfferTools = {
  readonly when: (at: string) => string;
  readonly money: (sen: number) => string;
  readonly tHand: Awaited<
    ReturnType<typeof getTranslations<"cancellations.handOver">>
  >;
};

/**
 * The words of each offer waiting for the caller (spec 0011, AC-26): the
 * spot and price, and the free leaving time they would take over, or that
 * it is too late to leave free.
 */
function receivedOfferWords(
  offers: readonly ReceivedHandover[],
  { when, money, tHand }: OfferTools,
): readonly ReceivedOfferWords[] {
  const now = Date.now();
  return offers.map((offer) => ({
    handoverId: offer.handoverId,
    fromName: offer.fromName,
    spotLine:
      offer.priceSen === 0
        ? tHand("spotLineFree", { slot: offer.slotNo })
        : tHand("spotLine", {
            slot: offer.slotNo,
            price: money(offer.priceSen),
          }),
    leaveLine:
      offer.priceSen === 0
        ? tHand("leaveAny")
        : new Date(offer.freeUntil).getTime() > now
          ? tHand("leaveUntil", { when: when(offer.freeUntil) })
          : tHand("tooLate"),
  }));
}
