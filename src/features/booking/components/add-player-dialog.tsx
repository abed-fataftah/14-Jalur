"use client";

import {
  startTransition,
  useEffect,
  useId,
  useState,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useQuickUndo } from "@/features/activity/components/use-quick-undo";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  firstCountry,
  PhoneFields,
} from "@/features/sign-in/components/phone-fields";
import type { ErrorMessageKey } from "@/lib/errors";
import { calendarWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import { parseMobile } from "@/lib/phone";
import { addWaiting } from "@/features/waitlist/actions";
import type { OfferedSpot } from "@/features/waitlist/queries";
import { addPlayer, lookUpPhone } from "../actions";
import type { BookablePlayer } from "../queries";

/** A message the dialog shows under its fields. */
type DialogError =
  | ErrorMessageKey
  | "ownerGame.add.pickSpot"
  | "ownerGame.add.pickPlayer"
  | "ownerGame.add.nameRule"
  | "ownerGame.add.notSaved";

/** An open spot the dialog can book, with its label. */
export type SpotChoice = { readonly slotNo: number; readonly label: string };

type PlayerOption = {
  readonly personId: string;
  readonly label: string;
};

type AddPlayerDialogProps = {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly gameId: string;
  /** spot books them. waitlist puts them last on the waitlist (spec 0010, AC-19). */
  readonly list: "spot" | "waitlist";
  /** Spots held for someone waiting: using one asks first (AC-21). */
  readonly offers: readonly OfferedSpot[];
  readonly spots: readonly SpotChoice[];
  /** The spot tapped on the pitch, preselected. */
  readonly initialSlot: number | undefined;
  readonly players: readonly BookablePlayer[];
  readonly allowedCountries: readonly string[];
  /** The club currency, for the owed warning (spec 0008, AC-39). */
  readonly currency: string;
  /** After a save, with the name shown in the toast. */
  readonly onAdded: (name: string) => void;
};

/**
 * Add a player (spec 0006, AC-13; pages/owner-game.md): a spot and either a
 * club member, searched by name or last 4 digits, or a new walk up with a
 * name and an optional phone. A phone that already belongs to someone shows
 * "This number is {name}", and the save books that person. The request id is
 * made when the dialog opens and kept for a retry. In waitlist mode there is
 * no spot to pick and the person goes last on the waitlist.
 */
export function AddPlayerDialog({
  open,
  onOpenChange,
  gameId,
  list,
  offers,
  spots,
  initialSlot,
  players,
  allowedCountries,
  currency,
  onAdded,
}: AddPlayerDialogProps) {
  const t = useTranslations("ownerGame.add");
  const tAll = useTranslations();
  const locale = useLocale();
  const quickUndo = useQuickUndo();
  const ids = { spot: useId(), player: useId(), name: useId() };
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [slot, setSlot] = useState<number | undefined>(initialSlot);
  const [mode, setMode] = useState<"member" | "walkUp">("member");
  const [picked, setPicked] = useState<PlayerOption | null>(null);
  const [name, setName] = useState("");
  const [country, setCountry] = useState(firstCountry(allowedCountries));
  const [number, setNumber] = useState("");
  const [match, setMatch] = useState<string | undefined>(undefined);
  const [error, setError] = useState<DialogError | undefined>(undefined);
  const [phoneError, setPhoneError] = useState<ErrorMessageKey | undefined>(
    undefined,
  );
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState<OfferedSpot | undefined>(undefined);
  const router = useRouter();
  const tManager = useTranslations("waitlist.manager");
  const tOverride = useTranslations("waitlist.override");
  const waitlist = list === "waitlist";

  const options: readonly PlayerOption[] = players.map((player) => ({
    personId: player.personId,
    label: [
      player.displayName,
      player.last4,
      player.kind === "walk_up" ? tAll("ownerGame.walkUp") : undefined,
    ]
      .filter((part) => part !== undefined)
      .join(" · "),
  }));

  // "This number is {name}": looked up once the typed number is a valid one.
  const typed = number.trim();
  const valid =
    typed !== "" && parseMobile(country, typed, allowedCountries).ok;
  useEffect(() => {
    if (!valid) {
      return;
    }
    const timer = setTimeout(() => {
      void lookUpPhone({ country, nationalNumber: typed }).then((result) => {
        setMatch(result.ok ? result.data?.displayName : undefined);
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [valid, country, typed]);
  const shownMatch = valid ? match : undefined;
  // A blocked player still books here; the admin sees what they owe (AC-39).
  const pickedOwes =
    picked === null
      ? undefined
      : players.find((player) => player.personId === picked.personId)?.owes;
  const owesLine =
    pickedOwes === undefined
      ? undefined
      : (() => {
          const since = calendarWords(pickedOwes.overdueSince, locale);
          return t("owes", {
            amount: formatMoney(pickedOwes.owedSen, currency, locale),
            weekday: since.weekdayShort,
            day: since.day,
            month: since.monthShort,
          });
        })();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!waitlist && slot === undefined) {
      setError("ownerGame.add.pickSpot");
      return;
    }
    if (mode === "member" && picked === null) {
      setError("ownerGame.add.pickPlayer");
      return;
    }
    const trimmed = name.trim();
    if (mode === "walkUp" && (trimmed === "" || trimmed.length > 40)) {
      setError("ownerGame.add.nameRule");
      return;
    }
    if (mode === "walkUp" && typed !== "") {
      const phone = parseMobile(country, typed, allowedCountries);
      if (!phone.ok) {
        setPhoneError(
          phone.error === "invalid_phone"
            ? "signIn.phone.invalid"
            : "signIn.phone.countryNotAllowed",
        );
        return;
      }
    }
    setError(undefined);
    setPhoneError(undefined);
    // The spot is held for someone else: ask once, then use it (AC-21).
    const offer = waitlist
      ? undefined
      : offers.find(
          (one) =>
            one.slotNo === slot &&
            !(mode === "member" && one.personId === picked?.personId),
        );
    if (offer !== undefined && offer.offerId !== asked?.offerId) {
      setAsked(offer);
      return;
    }
    setBusy(true);
    const who = {
      requestId,
      gameId,
      personId: mode === "member" ? picked?.personId : undefined,
      walkUpName: mode === "walkUp" ? trimmed : undefined,
      phone:
        mode === "walkUp" && typed !== ""
          ? { country, nationalNumber: typed }
          : undefined,
    };
    const result = await (
      slot === undefined || waitlist
        ? addWaiting(who)
        : addPlayer({ ...who, slotNo: slot, expectedOfferId: offer?.offerId })
    ).catch(() => undefined);
    // After the await: commit with the refreshed page the action brings, so
    // the sheet closes and "added" is said once the list shows the player.
    startTransition(() => {
      setBusy(false);
      if (result === undefined) {
        setError("ownerGame.add.notSaved");
        return;
      }
      if (!result.ok) {
        setAsked(undefined);
        setError(result.messageKey);
        // The offer changed since the dialog opened: read who has it now.
        if (result.error === "spot_offered") {
          router.refresh();
        }
        return;
      }
      const shown =
        mode === "member"
          ? (players.find((player) => player.personId === picked?.personId)
              ?.displayName ?? "")
          : result.data.existingPerson
            ? (shownMatch ?? trimmed)
            : trimmed;
      setRequestId(crypto.randomUUID());
      setPicked(null);
      setName("");
      setNumber("");
      setMatch(undefined);
      onAdded(shown);
      quickUndo(
        waitlist
          ? tManager("added", { name: shown })
          : result.data.existingPerson && mode === "walkUp"
            ? t("addedExisting", { name: shown })
            : t("added", { name: shown }),
        // Joining the waitlist has no undo (spec 0010, AC-24).
        waitlist ? undefined : result.data.activityId,
        undefined,
      );
    });
  };

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={waitlist ? tManager("add") : t("title")}
    >
      <form className="flex flex-col gap-5" onSubmit={submit} noValidate>
        {waitlist ? undefined : (
          <div className="flex flex-col gap-2">
            <span id={`${ids.spot}-label`} className="type-label">
              {t("spot")}
            </span>
            <Select
              items={spots.map((spot) => ({
                value: String(spot.slotNo),
                label: spot.label,
              }))}
              value={slot === undefined ? null : String(slot)}
              onValueChange={(value) => {
                if (typeof value === "string") {
                  setAsked(undefined);
                  setSlot(Number(value));
                }
              }}
            >
              <SelectTrigger
                id={ids.spot}
                aria-labelledby={`${ids.spot}-label`}
                className="w-full"
              >
                <SelectValue>
                  {() =>
                    spots.find((spot) => spot.slotNo === slot)?.label ?? ""
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {spots.map((spot) => (
                    <SelectItem key={spot.slotNo} value={String(spot.slotNo)}>
                      {spot.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        )}

        <ToggleGroup
          value={[mode]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "member" || next === "walkUp") {
              setMode(next);
              setError(undefined);
            }
          }}
          aria-label={t("who")}
          className="flex flex-wrap gap-2"
        >
          <ToggleGroupItem value="member">{t("member")}</ToggleGroupItem>
          <ToggleGroupItem value="walkUp">{t("walkUp")}</ToggleGroupItem>
        </ToggleGroup>

        {mode === "member" ? (
          <div className="flex flex-col gap-2">
            <label htmlFor={ids.player} className="type-label">
              {t("player")}
            </label>
            <Combobox
              items={options}
              itemToStringLabel={(option: PlayerOption) => option.label}
              isItemEqualToValue={(a: PlayerOption, b: PlayerOption) =>
                a.personId === b.personId
              }
              value={picked}
              onValueChange={(value) => setPicked(value ?? null)}
            >
              <ComboboxInput
                id={ids.player}
                placeholder={t("search")}
                aria-describedby={`${ids.player}-help`}
              />
              <ComboboxContent>
                <ComboboxEmpty>{t("noMatch")}</ComboboxEmpty>
                <ComboboxList>
                  {(option: PlayerOption) => (
                    <ComboboxItem key={option.personId} value={option}>
                      {option.label}
                    </ComboboxItem>
                  )}
                </ComboboxList>
              </ComboboxContent>
            </Combobox>
            <p id={`${ids.player}-help`} className="text-text-muted type-small">
              {t("searchHelp")}
            </p>
            <p
              aria-live="polite"
              className="font-semibold text-warning type-small empty:hidden"
            >
              {owesLine ?? ""}
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-2">
              <label htmlFor={ids.name} className="type-label">
                {t("name")}
              </label>
              <Input
                id={ids.name}
                value={name}
                maxLength={40}
                autoComplete="off"
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <PhoneFields
              label={t("phone")}
              countries={allowedCountries}
              country={country}
              nationalNumber={number}
              onCountry={setCountry}
              onNumber={(value) => {
                setNumber(value);
                setPhoneError(undefined);
              }}
              locked={busy}
              error={phoneError === undefined ? undefined : { key: phoneError }}
            />
            <p aria-live="polite" className="type-small empty:hidden">
              {shownMatch === undefined
                ? ""
                : waitlist
                  ? tManager("thisNumberIs", { name: shownMatch })
                  : t("thisNumberIs", { name: shownMatch })}
            </p>
          </>
        )}

        <p aria-live="polite" className="text-danger type-small empty:hidden">
          {error === undefined ? "" : tAll(error)}
        </p>

        <p
          aria-live="polite"
          className="font-semibold text-warning empty:hidden"
        >
          {asked === undefined ? "" : tOverride("title", { name: asked.name })}
        </p>

        <div className="flex flex-wrap justify-end gap-3">
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {t("cancel")}
          </Button>
          <Button type="submit" loading={busy}>
            {asked !== undefined
              ? tOverride("confirm")
              : waitlist
                ? tManager("add")
                : t("save")}
          </Button>
        </div>
      </form>
    </ResponsiveSheet>
  );
}
