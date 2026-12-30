"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { HandshakeIcon, SearchIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { searchPayMembers } from "@/features/payments/actions";
import { answerHandover, offerSpot, withdrawHandover } from "../actions";
import { MAX_HANDOVERS } from "../schemas";

/** One offer waiting for the caller, with its words worked out on the server. */
export type ReceivedOfferWords = {
  readonly handoverId: string;
  readonly fromName: string;
  /** "Spot 3, RM 15.00" */
  readonly spotLine: string;
  /** "Free to leave until …" or "It is too late to leave free." */
  readonly leaveLine: string;
};

type HandOverPanelProps = {
  readonly gameId: string;
  readonly canOffer: boolean;
  readonly offersLeft: number;
  readonly sentTo:
    { readonly handoverId: string; readonly toName: string } | undefined;
  readonly received: readonly ReceivedOfferWords[];
};

type Match = { readonly personId: string; readonly name: string };

/**
 * Handing a spot to a friend on the game page (spec 0011, AC-25, AC-26):
 * offers waiting for the caller with Take it and No thanks, the caller's own
 * offer with a way to take it back, and "Give my spot to a friend" with the
 * member search of the pay screen. Each write makes its request id when its
 * button is shown, so a retry never acts twice.
 */
export function HandOverPanel({
  gameId,
  canOffer,
  offersLeft,
  sentTo,
  received,
}: HandOverPanelProps) {
  const t = useTranslations("cancellations.handOver");
  // Only a booked player has fewer than 5 offers left, so 0 means they used
  // them all. That state shows its own line, so it must pass the early return.
  const usedAll = !canOffer && sentTo === undefined && offersLeft === 0;

  if (!canOffer && sentTo === undefined && received.length === 0 && !usedAll) {
    return undefined;
  }

  return (
    <div className="flex flex-col gap-3">
      {received.map((offer) => (
        <ReceivedOffer key={offer.handoverId} gameId={gameId} offer={offer} />
      ))}
      {sentTo === undefined ? undefined : (
        <SentOffer gameId={gameId} sentTo={sentTo} />
      )}
      {canOffer ? (
        <OfferSpot gameId={gameId} offersLeft={offersLeft} />
      ) : undefined}
      {usedAll ? (
        <p className="text-text-muted type-small">{t("noOffersLeft")}</p>
      ) : undefined}
    </div>
  );
}

function ReceivedOffer({
  gameId,
  offer,
}: {
  readonly gameId: string;
  readonly offer: ReceivedOfferWords;
}) {
  const t = useTranslations("cancellations.handOver");
  const tAll = useTranslations();
  const router = useRouter();
  const titleId = useId();
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState<"yes" | "no" | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  const answer = async (accept: boolean) => {
    setError(undefined);
    setBusy(accept ? "yes" : "no");
    const result = await answerHandover({
      requestId,
      gameId,
      handoverId: offer.handoverId,
      accept,
    }).catch(() => undefined);
    setBusy(undefined);
    if (result === undefined) {
      setError(tAll("errors.general"));
      return;
    }
    if (!result.ok) {
      setError(tAll(result.messageKey));
      router.refresh();
      return;
    }
    toast.success(accept ? t("tookIt") : t("declined"));
    router.refresh();
  };

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-3 rounded-lg border border-highlight bg-surface-1 p-4"
    >
      <h2 id={titleId} className="flex items-center gap-2 font-semibold">
        <HandshakeIcon aria-hidden="true" className="size-5 text-highlight" />
        {t("offeredTitle", { name: offer.fromName })}
      </h2>
      <p className="tabular-nums">{offer.spotLine}</p>
      <p className="text-text-muted type-small">{offer.leaveLine}</p>
      {error === undefined ? undefined : (
        <p role="alert" className="text-danger type-small">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          disabled={busy !== undefined}
          data-loading={busy === "yes" ? "" : undefined}
          aria-busy={busy === "yes"}
          onClick={() => void answer(true)}
        >
          {busy === "yes" ? t("taking") : t("takeIt")}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={busy !== undefined}
          data-loading={busy === "no" ? "" : undefined}
          aria-busy={busy === "no"}
          onClick={() => void answer(false)}
        >
          {t("noThanks")}
        </Button>
      </div>
    </section>
  );
}

function SentOffer({
  gameId,
  sentTo,
}: {
  readonly gameId: string;
  readonly sentTo: { readonly handoverId: string; readonly toName: string };
}) {
  const t = useTranslations("cancellations.handOver");
  const tAll = useTranslations();
  const router = useRouter();
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const withdraw = async () => {
    setError(undefined);
    setBusy(true);
    const result = await withdrawHandover({
      requestId,
      gameId,
      handoverId: sentTo.handoverId,
    }).catch(() => undefined);
    setBusy(false);
    if (result === undefined) {
      setError(tAll("errors.general"));
      return;
    }
    if (!result.ok) {
      setError(tAll(result.messageKey));
      router.refresh();
      return;
    }
    toast.success(t("withdrawn"));
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-2 rounded-md bg-surface-2 p-4">
      <p className="font-semibold">{t("sentTitle", { name: sentTo.toName })}</p>
      <p className="text-text-muted type-small">{t("sentBody")}</p>
      {error === undefined ? undefined : (
        <p role="alert" className="text-danger type-small">
          {error}
        </p>
      )}
      <Button
        type="button"
        variant="secondary"
        className="self-start"
        disabled={busy}
        data-loading={busy ? "" : undefined}
        aria-busy={busy}
        onClick={() => void withdraw()}
      >
        {busy ? t("withdrawing") : t("withdraw")}
      </Button>
    </div>
  );
}

function OfferSpot({
  gameId,
  offersLeft,
}: {
  readonly gameId: string;
  readonly offersLeft: number;
}) {
  const t = useTranslations("cancellations.handOver");
  const tAll = useTranslations();
  const router = useRouter();
  const ids = { search: useId(), results: useId(), error: useId() };
  const searchInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState<readonly Match[]>([]);
  const [picked, setPicked] = useState<Match | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  // Search members as the player types a name, as the pay screen does.
  useEffect(() => {
    const text = search.trim();
    if (text === "") {
      return;
    }
    const timer = setTimeout(async () => {
      const result = await searchPayMembers({ search: text }).catch(
        () => undefined,
      );
      setMatches(result?.ok === true ? result.data : []);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  const shownMatches = search.trim() === "" ? [] : matches;

  const send = async () => {
    if (picked === undefined) {
      return;
    }
    setError(undefined);
    setBusy(true);
    const result = await offerSpot({
      requestId,
      gameId,
      toPersonId: picked.personId,
    }).catch(() => undefined);
    setBusy(false);
    if (result === undefined) {
      setError(tAll("errors.general"));
      return;
    }
    if (!result.ok) {
      setError(tAll(result.messageKey));
      return;
    }
    toast.success(t("offered", { name: picked.name }));
    setOpen(false);
    router.refresh();
  };

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        className="self-start"
        onClick={() => {
          setRequestId(crypto.randomUUID());
          setSearch("");
          setMatches([]);
          setPicked(undefined);
          setError(undefined);
          setOpen(true);
        }}
      >
        <HandshakeIcon aria-hidden="true" />
        {t("give")}
      </Button>
      {offersLeft < MAX_HANDOVERS ? (
        <p className="text-text-muted type-small">
          {t("offersLeft", { n: offersLeft })}
        </p>
      ) : undefined}
      <ResponsiveSheet open={open} onOpenChange={setOpen} title={t("title")}>
        <div className="flex flex-col gap-4">
          <p className="text-text-muted">{t("body")}</p>
          {picked === undefined ? (
            <div className="flex flex-col gap-2">
              <label htmlFor={ids.search} className="type-label">
                {t("search")}
              </label>
              <div className="relative">
                <SearchIcon
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-text-muted"
                />
                <Input
                  ref={searchInput}
                  id={ids.search}
                  value={search}
                  autoComplete="off"
                  placeholder={t("searchPlaceholder")}
                  aria-controls={ids.results}
                  className="pl-11"
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
              <ul
                id={ids.results}
                aria-live="polite"
                className="flex flex-col rounded-md border border-hairline bg-surface-1 empty:hidden"
              >
                {shownMatches.map((match) => (
                  <li key={match.personId}>
                    <button
                      type="button"
                      className="flex min-h-12 w-full items-center px-4 text-left hover:bg-surface-2"
                      onClick={() => setPicked(match)}
                    >
                      {t("pick", { name: match.name })}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="font-semibold">
                {t("confirm", { name: picked.name })}
              </p>
              {error === undefined ? undefined : (
                <p id={ids.error} role="alert" className="text-danger">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap gap-3">
                <Button
                  type="button"
                  disabled={busy}
                  data-loading={busy ? "" : undefined}
                  aria-busy={busy}
                  onClick={() => void send()}
                >
                  {busy ? t("sending") : t("send")}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setPicked(undefined);
                    setError(undefined);
                    requestAnimationFrame(() => searchInput.current?.focus());
                  }}
                >
                  {t("pickAgain")}
                </Button>
              </div>
            </div>
          )}
        </div>
      </ResponsiveSheet>
    </>
  );
}
