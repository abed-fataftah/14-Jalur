"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import {
  CheckCircle2Icon,
  CopyIcon,
  DownloadIcon,
  ImageIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { dateWords } from "@/lib/game-time";
import { formatMoney, ringgitToSen, senToRinggitText } from "@/lib/money";
import { previewPay, searchPayMembers, sendProof } from "../actions";
import { addTarget, removeTarget, targetKey } from "../lib/states";
import type { PayScreen as PayScreenData, TargetView } from "../queries";
import { MAX_TARGETS, type PayMethod, type ProofTarget } from "../schemas";
import {
  preparePicture,
  uploadPicture,
  type PreparedPicture,
} from "./prepare-picture";

type Phase =
  | { readonly kind: "editing" }
  | { readonly kind: "saving" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "sent"; readonly dropped: boolean };

type PayScreenProps = {
  readonly screen: PayScreenData;
  readonly qr:
    { readonly viewUrl: string; readonly downloadUrl: string } | undefined;
  readonly currency: string;
  readonly timeZone: string;
  /** The targets the screen opens with (from the address, else the read's). */
  readonly initialTargets: readonly ProofTarget[];
  /** Set when an admin attaches for a player (AC-6). */
  readonly senderPersonId: string | undefined;
  /** Where "Done" goes after sending. */
  readonly doneHref: string;
};

/** The base choice of what the receipt covers: the booking it opened from, or the balance. */
type Base = "booking" | "balance";

function baseOf(targets: readonly ProofTarget[]): Base {
  return targets.some((target) => target.kind === "booking")
    ? "booking"
    : "balance";
}

/**
 * The pay screen (spec 0008, AC-1 to AC-5, AC-22): what is owed, the club
 * QR or the bank details, what the receipt covers, the picture, the amount
 * and one "I've paid" step. "Sent" shows only after the receipt saved; a
 * failure keeps everything on screen with Retry, which reuses the request
 * id so a retry never makes a second receipt.
 */
export function PayScreen({
  screen,
  qr,
  currency,
  timeZone,
  initialTargets,
  senderPersonId,
  doneHref,
}: PayScreenProps) {
  const t = useTranslations("payments.pay");
  const tAll = useTranslations();
  const locale = useLocale();
  const ids = {
    amount: useId(),
    amountHelp: useId(),
    amountError: useId(),
    picture: useId(),
    pictureError: useId(),
    search: useId(),
    cover: useId(),
    tab: useId(),
  };
  const money = (sen: number) => formatMoney(sen, currency, locale);

  // One request id per screen: Retry sends it again (AC-4).
  const [requestId] = useState(() => crypto.randomUUID());
  const [method, setMethod] = useState<PayMethod>(
    qr === undefined ? "transfer" : "qr",
  );
  const [targets, setTargets] =
    useState<readonly ProofTarget[]>(initialTargets);
  const [views, setViews] = useState<readonly TargetView[]>(screen.targets);
  const [totalSen, setTotalSen] = useState(screen.totalSen);
  const [edited, setEdited] = useState(false);
  const [typed, setTyped] = useState(
    screen.totalSen > 0 ? senToRinggitText(screen.totalSen) : "",
  );
  const [picture, setPicture] = useState<PreparedPicture | undefined>(
    undefined,
  );
  const [pictureError, setPictureError] = useState<string | undefined>(
    undefined,
  );
  const [amountError, setAmountError] = useState<string | undefined>(undefined);
  const [uploaded, setUploaded] = useState<
    | { readonly picture: PreparedPicture; readonly pendingUploadId: string }
    | undefined
  >(undefined);
  const [phase, setPhase] = useState<Phase>({ kind: "editing" });
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState<
    readonly { readonly personId: string; readonly name: string }[]
  >([]);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(
    () =>
      new Map(
        screen.targets.flatMap((view) =>
          view.target.kind === "person" && view.name !== undefined
            ? [[view.target.personId, view.name] as const]
            : [],
        ),
      ),
  );
  const [, startPreview] = useTransition();
  const fileInput = useRef<HTMLInputElement>(null);
  const pictureButton = useRef<HTMLButtonElement>(null);
  const amountInput = useRef<HTMLInputElement>(null);
  const firstRender = useRef(true);

  // The amount follows the targets until the player types (AC-2).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    startPreview(async () => {
      const result = await previewPay({
        personId: senderPersonId,
        targets: [...targets],
      });
      if (result.ok) {
        setViews(result.data.targets);
        setTotalSen(result.data.totalSen);
        if (!edited) {
          setTyped(
            result.data.totalSen > 0
              ? senToRinggitText(result.data.totalSen)
              : "",
          );
        }
      }
    });
    // Only a change of targets reads again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets]);

  // Search members as the player types a name.
  useEffect(() => {
    const text = search.trim();
    if (text === "") {
      return;
    }
    const timer = setTimeout(async () => {
      const result = await searchPayMembers({ search: text });
      setMatches(result.ok ? result.data : []);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(
    () => () => {
      if (picture !== undefined) {
        URL.revokeObjectURL(picture.previewUrl);
      }
    },
    [picture],
  );

  const base = baseOf(targets);
  const people = targets.filter(
    (target): target is Extract<ProofTarget, { kind: "person" }> =>
      target.kind === "person",
  );
  const full = targets.length >= MAX_TARGETS;
  // An empty search shows no matches, whatever the last search found.
  const shownMatches = search.trim() === "" ? [] : matches;
  const busy = phase.kind === "saving";

  const setBase = (next: Base) => {
    const rest = targets.filter(
      (target) => target.kind !== "booking" && target.kind !== "balance",
    );
    const head: ProofTarget =
      next === "booking" && screen.bookingId !== undefined
        ? { kind: "booking", bookingId: screen.bookingId }
        : { kind: "balance" };
    setTargets([head, ...rest]);
  };

  const addPerson = (personId: string, name: string) => {
    setNames((current) => new Map([...current, [personId, name]]));
    setTargets((current) =>
      addTarget(current, { kind: "person", personId }, MAX_TARGETS),
    );
    setSearch("");
    setMatches([]);
  };

  const pickPicture = async (file: File | undefined) => {
    if (file === undefined) {
      return;
    }
    setPictureError(undefined);
    const prepared = await preparePicture(file);
    if (prepared === undefined) {
      setPicture(undefined);
      setPictureError(t("picture.cannotOpen"));
      return;
    }
    setPicture(prepared);
  };

  const owedLine = (view: TargetView): string => {
    const words =
      view.startsAt === undefined
        ? undefined
        : dateWords(view.startsAt, timeZone, locale);
    const game =
      words === undefined
        ? undefined
        : t("gameWhen", {
            weekday: words.weekdayShort,
            day: words.day,
            month: words.monthShort,
            time: words.time,
          });
    switch (view.target.kind) {
      case "booking":
        return t("covers.booking", {
          game: game ?? "",
          amount: money(view.owedSen),
        });
      case "person":
        return t("covers.person", {
          name: view.name ?? names.get(view.target.personId) ?? t("someone"),
          amount: money(view.owedSen),
        });
      case "balance":
        return t("covers.balance", { amount: money(view.owedSen) });
    }
  };

  const send = async () => {
    const amount = ringgitToSen(typed);
    const amountOk = amount.ok && amount.sen >= 1;
    setAmountError(amountOk ? undefined : t("amount.invalid"));
    setPictureError(picture === undefined ? t("picture.required") : undefined);
    if (picture === undefined) {
      pictureButton.current?.focus();
      return;
    }
    if (!amountOk) {
      amountInput.current?.focus();
      return;
    }

    setPhase({ kind: "saving" });
    // A retry after a failed save reuses the picture already uploaded.
    const pendingUploadId =
      uploaded !== undefined && uploaded.picture === picture
        ? uploaded.pendingUploadId
        : await (async () => {
            const outcome = await uploadPicture(picture, "receipt");
            if (!outcome.ok) {
              return undefined;
            }
            setUploaded({ picture, pendingUploadId: outcome.pendingUploadId });
            return outcome.pendingUploadId;
          })();
    if (pendingUploadId === undefined) {
      setPhase({ kind: "failed", message: t("failed.upload") });
      return;
    }

    const result = await sendProof({
      requestId,
      pendingUploadId,
      method,
      claimedAmountSen: amount.sen,
      targets: [...targets],
      senderPersonId,
    });
    if (!result.ok) {
      setPhase({ kind: "failed", message: tAll(result.messageKey) });
      return;
    }
    const dropped = result.data.droppedBookingIds.length > 0;
    setPhase({ kind: "sent", dropped });
    toast.success(t("sent.title"));
  };

  if (phase.kind === "sent") {
    return (
      <section
        aria-labelledby="pay-sent"
        className="flex max-w-xl flex-col items-start gap-4 rounded-lg border border-hairline bg-surface-1 p-6"
      >
        <CheckCircle2Icon aria-hidden="true" className="size-8 text-success" />
        <h2
          id="pay-sent"
          className="type-h2"
          tabIndex={-1}
          ref={(node) => node?.focus()}
        >
          {t("sent.title")}
        </h2>
        <p>{t("sent.body")}</p>
        {phase.dropped ? <p role="status">{t("sent.dropped")}</p> : undefined}
        <Link
          href={doneHref}
          className={buttonVariants({ variant: "secondary" })}
        >
          {t("sent.done")}
        </Link>
      </section>
    );
  }

  return (
    <div className="flex max-w-xl flex-col gap-8">
      {/* 1. What is owed for the chosen targets. */}
      <section aria-labelledby="pay-owed" className="flex flex-col gap-1">
        <h2 id="pay-owed" className="text-text-muted type-label">
          {screen.isSelf
            ? t("owed.self")
            : t("owed.for", { name: screen.senderName })}
        </h2>
        <p
          className="text-highlight type-number tabular-nums"
          aria-live="polite"
        >
          {money(totalSen)}
        </p>
        {screen.creditSen > 0 ? (
          <p className="text-text-muted type-small">
            {t("owed.credit", { amount: money(screen.creditSen) })}
          </p>
        ) : undefined}
      </section>

      {/* 2. How to pay: QR first, then bank transfer. */}
      <section aria-labelledby={ids.tab} className="flex flex-col gap-4">
        <h2 id={ids.tab} className="type-h3">
          {t("how.title")}
        </h2>
        <ToggleGroup
          aria-labelledby={ids.tab}
          value={[method]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "qr" || next === "transfer") {
              setMethod(next);
            }
          }}
        >
          <ToggleGroupItem value="qr">{t("how.qr")}</ToggleGroupItem>
          <ToggleGroupItem value="transfer">
            {t("how.transfer")}
          </ToggleGroupItem>
        </ToggleGroup>

        {method === "qr" ? (
          qr === undefined ? (
            <p className="text-text-muted">{t("qr.none")}</p>
          ) : (
            <div className="flex flex-col items-start gap-3">
              {/* A signed link the server made; next/image would cache it. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={qr.viewUrl}
                alt={t("qr.alt")}
                className="w-full max-w-72 rounded-md bg-text p-2"
              />
              <a
                href={qr.downloadUrl}
                download
                className={buttonVariants({ variant: "secondary" })}
              >
                <DownloadIcon aria-hidden="true" />
                {t("qr.save")}
              </a>
              <p className="text-text-muted type-small">{t("qr.help")}</p>
            </div>
          )
        ) : screen.bank.accountNo === undefined &&
          screen.bank.name === undefined ? (
          <p className="text-text-muted">{t("transfer.none")}</p>
        ) : (
          <dl className="flex flex-col">
            {screen.bank.name === undefined ? undefined : (
              <div className="flex min-h-12 items-center justify-between gap-4 border-b border-hairline">
                <dt className="text-text-muted">{t("transfer.bank")}</dt>
                <dd className="text-right">{screen.bank.name}</dd>
              </div>
            )}
            {screen.bank.accountNo === undefined ? undefined : (
              <div className="flex min-h-12 items-center justify-between gap-4 border-b border-hairline">
                <dt className="text-text-muted">{t("transfer.account")}</dt>
                <dd className="flex items-center gap-2 tabular-nums">
                  {screen.bank.accountNo}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("transfer.copy")}
                    onClick={async () => {
                      await navigator.clipboard.writeText(
                        (screen.bank.accountNo ?? "").replaceAll(" ", ""),
                      );
                      toast.success(t("transfer.copied"));
                    }}
                  >
                    <CopyIcon aria-hidden="true" />
                  </Button>
                </dd>
              </div>
            )}
            {screen.bank.holder === undefined ? undefined : (
              <div className="flex min-h-12 items-center justify-between gap-4 border-b border-hairline">
                <dt className="text-text-muted">{t("transfer.holder")}</dt>
                <dd className="text-right">{screen.bank.holder}</dd>
              </div>
            )}
            <p className="mt-3 font-semibold">
              {t("transfer.reference", { name: screen.senderName })}
            </p>
          </dl>
        )}
      </section>

      {/* 3. What the receipt covers. */}
      <section aria-labelledby={ids.cover} className="flex flex-col gap-4">
        <h2 id={ids.cover} className="type-h3">
          {t("cover.title")}
        </h2>
        <ToggleGroup
          aria-labelledby={ids.cover}
          value={[base]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "booking" || next === "balance") {
              setBase(next);
            }
          }}
        >
          {screen.bookingId === undefined ? undefined : (
            <ToggleGroupItem value="booking">
              {t("cover.booking")}
            </ToggleGroupItem>
          )}
          <ToggleGroupItem value="balance">
            {screen.isSelf
              ? t("cover.balance")
              : t("cover.theirBalance", { name: screen.senderName })}
          </ToggleGroupItem>
        </ToggleGroup>

        {people.length === 0 ? undefined : (
          <ul className="flex flex-wrap gap-2" aria-label={t("cover.people")}>
            {people.map((target) => {
              const name = names.get(target.personId) ?? t("someone");
              return (
                <li key={target.personId}>
                  <Button
                    type="button"
                    variant="secondary"
                    size="dense"
                    onClick={() =>
                      setTargets((current) =>
                        removeTarget(current, targetKey(target)),
                      )
                    }
                    aria-label={t("cover.remove", { name })}
                  >
                    {name}
                    <XIcon aria-hidden="true" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex flex-col gap-2">
          <label htmlFor={ids.search} className="type-label">
            {t("cover.add")}
          </label>
          <div className="relative">
            <SearchIcon
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-text-muted"
            />
            <Input
              id={ids.search}
              value={search}
              disabled={full || busy}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("cover.addPlaceholder")}
              autoComplete="off"
              className="pl-11"
            />
          </div>
          {full ? (
            <p className="text-text-muted type-small">
              {t("cover.full", { n: MAX_TARGETS })}
            </p>
          ) : undefined}
          {shownMatches.length === 0 ? undefined : (
            <ul className="flex flex-col rounded-md border border-hairline bg-surface-1">
              {shownMatches.map((match) => (
                <li key={match.personId}>
                  <button
                    type="button"
                    className="flex min-h-12 w-full items-center px-4 text-left hover:bg-surface-2"
                    onClick={() => addPerson(match.personId, match.name)}
                  >
                    {t("cover.addName", { name: match.name })}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <ul className="flex flex-col gap-1 text-text-muted type-small">
          {views.map((view) => (
            <li key={targetKey(view.target)}>{owedLine(view)}</li>
          ))}
        </ul>
      </section>

      {/* 4. The receipt picture (always required). */}
      <section aria-labelledby={ids.picture} className="flex flex-col gap-3">
        <h2 id={ids.picture} className="type-h3">
          {t("picture.title")}
        </h2>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            void pickPicture(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        {picture === undefined ? undefined : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={picture.previewUrl}
            alt={t("picture.preview")}
            className="max-h-72 w-fit max-w-full rounded-md border border-hairline object-contain"
          />
        )}
        <Button
          ref={pictureButton}
          type="button"
          variant="secondary"
          className="self-start"
          disabled={busy}
          aria-describedby={
            pictureError === undefined ? undefined : ids.pictureError
          }
          aria-invalid={pictureError !== undefined}
          onClick={() => fileInput.current?.click()}
        >
          <ImageIcon aria-hidden="true" />
          {picture === undefined ? t("picture.add") : t("picture.change")}
        </Button>
        {pictureError === undefined ? (
          <p className="text-text-muted type-small">{t("picture.help")}</p>
        ) : (
          <p id={ids.pictureError} className="text-danger type-small">
            {pictureError}
          </p>
        )}
      </section>

      {/* 5. The amount sent. */}
      <div className="flex flex-col gap-2">
        <label htmlFor={ids.amount} className="type-label">
          {t("amount.label")}
        </label>
        <Input
          ref={amountInput}
          id={ids.amount}
          inputMode="decimal"
          value={typed}
          disabled={busy}
          aria-invalid={amountError !== undefined}
          aria-describedby={
            amountError === undefined ? ids.amountHelp : ids.amountError
          }
          onChange={(event) => {
            setEdited(true);
            setTyped(event.target.value);
          }}
          className="max-w-48 tabular-nums"
        />
        {amountError === undefined ? (
          <p id={ids.amountHelp} className="text-text-muted type-small">
            {t("amount.help")}
          </p>
        ) : (
          <p id={ids.amountError} className="text-danger type-small">
            {amountError}
          </p>
        )}
      </div>

      {/* 6. One "I've paid" step. */}
      <div className="flex flex-col gap-3">
        {phase.kind === "failed" ? (
          <p role="alert" className="text-danger">
            {phase.message} {t("failed.kept")}
          </p>
        ) : undefined}
        <Button
          type="button"
          className={cn("w-full md:w-auto md:self-start")}
          data-loading={busy ? "" : undefined}
          aria-busy={busy}
          onClick={() => void send()}
        >
          {busy
            ? t("saving")
            : phase.kind === "failed"
              ? t("retry")
              : t("paid")}
        </Button>
        <p className="text-text-muted type-small">{t("note")}</p>
      </div>
    </div>
  );
}
