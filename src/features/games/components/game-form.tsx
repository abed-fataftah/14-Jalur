"use client";

import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { PlusIcon } from "lucide-react";
import { cn } from "cn";
import { Pitch } from "@/components/pitch/pitch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  START_TIMES,
  calendarWords,
  clockText,
  dateWords,
} from "@/lib/game-time";
import { CANCEL_HOURS } from "@/features/cancellations/schemas";
import type { ErrorName } from "@/lib/errors";
import { ringgitToSen } from "@/lib/money";
import { FORMATION_PRESETS, type PlayersPerSide } from "@/lib/pitch/formations";
import { spotRoles } from "@/lib/pitch/roles";
import type { PitchSpot, SpotRole } from "@/lib/pitch/types";
import { createGame, updateGame } from "../actions";
import type { BookedForEdit, FieldOption } from "../queries";
import {
  FORM_ORDER,
  HOLD_MINUTES,
  KEEPER_HOURS,
  PAYMENT_TIMINGS,
  LENGTHS,
  PLAYERS_PER_SIDE,
  checkGameForm,
  type FieldError,
  type GameFormErrors,
  type GameFormField,
  type GameFormValues,
} from "../schemas";
import { AddFieldDialog } from "./add-field-dialog";
import { ConfirmDialog } from "./confirm-dialog";

export type GameFormMode =
  | { readonly kind: "new" }
  | {
      readonly kind: "edit";
      readonly gameId: string;
      readonly version: number;
      readonly bookedCount: number;
      readonly seriesRunning: boolean;
      /** Active bookings in booking order (spec 0011, AC-20). */
      readonly booked: readonly BookedForEdit[];
      /** The cutoff has passed, so people moved out may be on their way. */
      readonly cutoffPassed: boolean;
    };

/** What Save asks before it saves an edit, in this order (spec 0011). */
type Ask = "apply" | "price" | "spots";

/** The answers given so far; undefined is not asked yet. */
type SaveChoices = {
  readonly applyTo?: "this" | "series";
  readonly repriceBooked?: boolean;
  readonly moveBookingIds?: readonly string[];
};

type GameFormProps = {
  readonly mode: GameFormMode;
  readonly fields: readonly FieldOption[];
  readonly initial: GameFormValues;
  /** Today in club time, the earliest date the picker offers. */
  readonly today: string;
  /** Where Cancel goes. */
  readonly cancelHref: string;
};

type TopError = "save" | "changed" | undefined;

/** The last to book, who lose their spot when there are fewer spots than people. Pure. */
export function moversFor(
  booked: readonly BookedForEdit[],
  playerLimit: number,
): readonly BookedForEdit[] {
  return booked.length > playerLimit ? booked.slice(playerLimit) : [];
}

/** The typed price changed, read as money rather than as text. Pure. */
export function priceChanged(before: string, after: string): boolean {
  const a = ringgitToSen(before);
  const b = ringgitToSen(after);
  return a.ok && b.ok ? a.sen !== b.sen : before !== after;
}

function presetsFor(perSide: number, current: string): readonly string[] {
  const presets =
    PLAYERS_PER_SIDE.find((count) => count === perSide) === undefined
      ? []
      : FORMATION_PRESETS[perSide as PlayersPerSide];
  return presets.includes(current) || current === ""
    ? presets
    : [...presets, current];
}

/** Where a named error from the server is shown (spec 0005, "Error to field"). */
function placeServerError(
  error: ErrorName | "unknown",
  bookedCount: number,
): { readonly field: GameFormField; readonly shown: FieldError } | TopError {
  switch (error) {
    case "start_in_past":
      return { field: "localDate", shown: { key: "gameForm.err.past" } };
    case "game_started":
      return { field: "localDate", shown: { key: "errors.game_started" } };
    case "field_not_found":
      return { field: "fieldId", shown: { key: "errors.field_not_found" } };
    case "invalid_formation":
      return { field: "formation", shown: { key: "errors.invalid_formation" } };
    case "invalid_spot_count":
      return {
        field: "playerLimit",
        shown: { key: "errors.invalid_spot_count" },
      };
    case "spots_below_booked":
      return {
        field: "playerLimit",
        shown: { key: "gameForm.err.spotsLow", values: { n: bookedCount } },
      };
    case "format_locked":
      return {
        field: "playersPerSide",
        shown: { key: "errors.format_locked" },
      };
    case "game_changed":
      return "changed";
    default:
      return "save";
  }
}

function sameValues(a: GameFormValues, b: GameFormValues): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** True when a detail other than the repeat switch changed. */
function detailsChanged(a: GameFormValues, b: GameFormValues): boolean {
  return !sameValues(
    { ...a, repeatWeekly: false },
    { ...b, repeatWeekly: false },
  );
}

/**
 * The new game and edit game form (spec 0005, AC-1 to AC-6, AC-9, AC-10,
 * AC-16; pages/game-form.md). The preview pitch redraws as the format,
 * formation, spots and positions matter change. Errors show under each field
 * and focus moves to the first one. Success shows only after the server
 * returns. The request id is made when the form opens and replaced only
 * after a save succeeds, so a retry after a timeout saves once.
 */
export function GameForm({
  mode,
  fields: startFields,
  initial,
  today,
  cancelHref,
}: GameFormProps) {
  const t = useTranslations("gameForm");
  const tGames = useTranslations("games");
  const tAll = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const prefix = useId();
  const idOf = (field: GameFormField | string): string => `${prefix}-${field}`;

  const [values, setValues] = useState<GameFormValues>(initial);
  // The exact moment free leaving ends, worked out in club time from the
  // date and start typed (spec 0011, AC-1). Undefined while either is unset.
  const cancelAt = cutoffWords(
    values.localDate,
    values.localStart,
    values.cancelHours,
    locale,
  );
  const [fields, setFields] = useState(startFields);
  const [errors, setErrors] = useState<GameFormErrors>({});
  const [checked, setChecked] = useState(false);
  const [top, setTop] = useState<TopError>();
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [addFieldOpen, setAddFieldOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [asking, setAsking] = useState<Ask | undefined>(undefined);
  const [made, setMade] = useState<SaveChoices>({});
  const [bookedChanged, setBookedChanged] = useState(false);
  const [payerNames, setPayerNames] = useState<string | undefined>(undefined);

  const bookedCount = mode.kind === "edit" ? mode.bookedCount : 0;
  const movers =
    mode.kind === "edit" ? moversFor(mode.booked, values.playerLimit) : [];
  const formatLocked = bookedCount > 0;
  const dirty = !sameValues(values, initial);

  // Leaving the page with changes asks first (the browser's own prompt).
  useEffect(() => {
    if (!dirty || done) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, done]);

  const change = (next: Partial<GameFormValues>) => {
    const merged = { ...values, ...next };
    setValues(merged);
    setTop(undefined);
    if (checked) {
      const result = checkGameForm(merged);
      setErrors(result.ok ? {} : result.errors);
    }
  };

  const changePerSide = (perSide: number) => {
    const presets = presetsFor(perSide, "");
    change({
      playersPerSide: perSide,
      formation: presets[0] ?? "",
      playerLimit: 2 * perSide,
    });
  };

  const focusFirst = (found: GameFormErrors) => {
    const first = FORM_ORDER.find((field) => found[field] !== undefined);
    if (first === undefined) {
      return;
    }
    const element = document.getElementById(idOf(first));
    const target = element?.matches("input, button")
      ? element
      : element?.querySelector<HTMLElement>("input, button:not([disabled])");
    target?.focus();
  };

  const save = async (choices: SaveChoices) => {
    setSaving(true);
    setTop(undefined);
    setPayerNames(undefined);
    const result =
      mode.kind === "new"
        ? await createGame({ requestId, form: values })
        : await updateGame({
            requestId,
            gameId: mode.gameId,
            expectedVersion: mode.version,
            applyTo: choices.applyTo ?? "this",
            form: values,
            repriceBooked: choices.repriceBooked ?? false,
            moveBookingIds:
              choices.moveBookingIds === undefined
                ? undefined
                : [...choices.moveBookingIds],
          });
    setSaving(false);
    setAsking(undefined);

    if (result.ok) {
      setDone(true);
      setRequestId(crypto.randomUUID());
      toast.success(t(mode.kind === "new" ? "created" : "saved"));
      const gameId =
        mode.kind === "new" && "gameId" in result.data
          ? result.data.gameId
          : mode.kind === "edit"
            ? mode.gameId
            : "";
      router.push(`/admin/games/${gameId}`);
      return;
    }
    if (result.error === "form") {
      setChecked(true);
      setErrors(result.fields);
      focusFirst(result.fields);
      return;
    }
    // The people to move changed since the dialog opened (AC-20): show the
    // names as they are now and ask again.
    if (
      result.error === "booked_changed" ||
      result.error === "spots_below_booked"
    ) {
      setBookedChanged(true);
      setMade({ ...choices, moveBookingIds: undefined });
      setAsking("spots");
      router.refresh();
      return;
    }
    if (result.error === "payer_not_a_member" && result.detail !== undefined) {
      setPayerNames(result.detail);
      return;
    }
    const placed = placeServerError(result.error, bookedCount);
    if (placed === "changed" || placed === "save" || placed === undefined) {
      setTop(placed ?? "save");
      return;
    }
    const found = { [placed.field]: placed.shown };
    setErrors(found);
    focusFirst(found);
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setChecked(true);
    const result = checkGameForm(values);
    if (!result.ok) {
      setErrors(result.errors);
      focusFirst(result.errors);
      return;
    }
    setErrors({});
    setBookedChanged(false);
    proceed({});
  };

  // Asks what is still open, one dialog at a time, then saves.
  const proceed = (choices: SaveChoices) => {
    setMade(choices);
    const next = nextAsk(choices);
    if (next !== undefined) {
      setAsking(next);
      return;
    }
    void save(choices);
  };

  const nextAsk = (choices: SaveChoices): Ask | undefined => {
    if (mode.kind !== "edit") {
      return undefined;
    }
    if (
      choices.applyTo === undefined &&
      mode.seriesRunning &&
      values.repeatWeekly &&
      detailsChanged(values, initial)
    ) {
      return "apply";
    }
    if (
      choices.repriceBooked === undefined &&
      bookedCount > 0 &&
      priceChanged(initial.price, values.price)
    ) {
      return "price";
    }
    if (choices.moveBookingIds === undefined && movers.length > 0) {
      return "spots";
    }
    return undefined;
  };

  const leave = () => {
    if (dirty) {
      setLeaveOpen(true);
      return;
    }
    router.push(cancelHref);
  };

  const roles = useMemo(
    () =>
      spotRoles(
        values.playersPerSide,
        values.formation,
        values.playerLimit,
        values.positionsMatter,
      ),
    [
      values.playersPerSide,
      values.formation,
      values.playerLimit,
      values.positionsMatter,
    ],
  );
  const previewSpots: readonly PitchSpot[] = roles.map((spot) => ({
    slotNo: spot.slotNo,
    role: spot.role,
    status: "open",
    player: undefined,
  }));
  const summary = useMemo(() => {
    const pitch = roles.filter(
      (spot) => spot.slotNo <= 2 * values.playersPerSide,
    );
    const bench = roles.length - pitch.length;
    const count = (role: SpotRole) =>
      pitch.filter((spot) => spot.role === role).length;
    const parts = [
      ...(
        ["keeper", "defender", "midfielder", "forward", "any"] as const
      ).flatMap((role) =>
        count(role) > 0 ? [t(`roleCount.${role}`, { n: count(role) })] : [],
      ),
      ...(bench > 0 ? [t("roleCount.bench", { n: bench })] : []),
    ];
    return t("previewSummary", {
      total: roles.length,
      parts: new Intl.ListFormat(locale, { type: "conjunction" }).format(parts),
    });
  }, [roles, values.playersPerSide, t, locale]);

  const autoName = tGames("autoName", {
    weekday: calendarWords(
      values.localDate === "" ? today : values.localDate,
      locale,
    ).weekdayLong,
    n: values.playersPerSide,
  });
  const formations = presetsFor(values.playersPerSide, values.formation);
  const fieldItems = fields.map((field) => ({
    value: field.id,
    label: field.name,
  }));
  const startItems = START_TIMES.map((time) => ({
    value: time,
    label: clockText(time, locale),
  }));

  const errorText = (field: GameFormField): string | undefined => {
    const found = errors[field];
    return found === undefined ? undefined : tAll(found.key, found.values);
  };
  const described = (field: GameFormField, help?: string): string =>
    [help, `${idOf(field)}-error`].filter(Boolean).join(" ");
  const invalid = (field: GameFormField): true | undefined =>
    errors[field] === undefined ? undefined : true;
  const errorLine = (field: GameFormField) => (
    <p
      id={`${idOf(field)}-error`}
      className="text-danger type-small empty:hidden"
    >
      {errorText(field) ?? ""}
    </p>
  );

  const preview = (
    <div className="flex flex-col gap-2">
      <p className="type-label">
        {t("preview", {
          n: values.playersPerSide,
          formation: values.formation,
          spots: values.playerLimit,
        })}
      </p>
      <p className="text-text-muted type-small">{t("previewHelp")}</p>
      <p className="sr-only" aria-live="polite">
        {summary}
      </p>
      <div
        aria-hidden="true"
        className="w-full max-w-[400px] motion-safe:[&_li]:transition-[top,left] motion-safe:[&_li]:duration-(--dur-mod-2) motion-safe:[&_li]:ease-(--ease-standard)"
      >
        <Pitch
          mode="two-sides"
          tilted={false}
          skin="gold"
          formation={values.formation}
          playersPerSide={values.playersPerSide}
          positionsMatter={values.positionsMatter}
          spots={previewSpots}
          selectedSlotNo={undefined}
          onPickSpot={undefined}
          onPickCard={undefined}
        />
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-6 pb-24 md:pb-0">
      <h1 className="type-title md:type-display">
        {t(mode.kind === "new" ? "new" : "edit")}
      </h1>

      <div className="grid grid-cols-1 gap-8 md:grid-cols-[minmax(0,1fr)_320px] lg:grid-cols-[minmax(0,560px)_400px]">
        <form
          onSubmit={submit}
          noValidate
          className="flex min-w-0 flex-col gap-6"
        >
          <fieldset disabled={saving} className="flex min-w-0 flex-col gap-6">
            {/* Name */}
            <div className="flex flex-col gap-2">
              <label htmlFor={idOf("name")} className="type-label">
                {t("name")}
              </label>
              <Input
                id={idOf("name")}
                value={values.name}
                maxLength={60}
                autoComplete="off"
                onChange={(event) => change({ name: event.target.value })}
                aria-invalid={invalid("name")}
                aria-describedby={described("name", `${idOf("name")}-help`)}
              />
              <p
                id={`${idOf("name")}-help`}
                className="text-text-muted type-small"
              >
                {t("nameHelp", { auto: autoName })}
              </p>
              {errorLine("name")}
            </div>

            {/* Date, start, length */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="flex flex-col gap-2">
                <label htmlFor={idOf("localDate")} className="type-label">
                  {t("date")}
                </label>
                <Input
                  id={idOf("localDate")}
                  type="date"
                  min={today}
                  value={values.localDate}
                  onChange={(event) =>
                    change({ localDate: event.target.value })
                  }
                  aria-invalid={invalid("localDate")}
                  aria-describedby={described("localDate")}
                />
                {errorLine("localDate")}
              </div>
              <div className="flex flex-col gap-2">
                <span id={`${idOf("localStart")}-label`} className="type-label">
                  {t("start")}
                </span>
                <Select
                  items={startItems}
                  value={values.localStart === "" ? null : values.localStart}
                  onValueChange={(value) => {
                    if (typeof value === "string") {
                      change({ localStart: value });
                    }
                  }}
                >
                  <SelectTrigger
                    id={idOf("localStart")}
                    aria-labelledby={`${idOf("localStart")}-label`}
                    aria-invalid={invalid("localStart")}
                    aria-describedby={described("localStart")}
                    className="w-full"
                  >
                    <SelectValue>
                      {() =>
                        values.localStart === ""
                          ? ""
                          : clockText(values.localStart, locale)
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {startItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {errorLine("localStart")}
              </div>
              <div className="flex flex-col gap-2">
                <span
                  id={`${idOf("durationMinutes")}-label`}
                  className="type-label"
                >
                  {t("length")}
                </span>
                <Select
                  items={LENGTHS.map((minutes) => ({
                    value: String(minutes),
                    label: t("lengthOption", { minutes }),
                  }))}
                  value={String(values.durationMinutes)}
                  onValueChange={(value) => {
                    if (typeof value === "string") {
                      change({ durationMinutes: Number(value) });
                    }
                  }}
                >
                  <SelectTrigger
                    id={idOf("durationMinutes")}
                    aria-labelledby={`${idOf("durationMinutes")}-label`}
                    aria-invalid={invalid("durationMinutes")}
                    aria-describedby={described("durationMinutes")}
                    className="w-full"
                  >
                    <SelectValue>
                      {() =>
                        t("lengthOption", { minutes: values.durationMinutes })
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {LENGTHS.map((minutes) => (
                        <SelectItem key={minutes} value={String(minutes)}>
                          {t("lengthOption", { minutes })}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {errorLine("durationMinutes")}
              </div>
            </div>

            {/* Field */}
            <div className="flex flex-col gap-2">
              <span id={`${idOf("fieldId")}-label`} className="type-label">
                {t("field")}
              </span>
              <div className="flex flex-wrap items-center gap-3">
                {fields.length === 0 ? (
                  <p
                    id={idOf("fieldId")}
                    className="text-text-muted type-small"
                  >
                    {t("noFields")}
                  </p>
                ) : (
                  <Select
                    items={fieldItems}
                    value={values.fieldId === "" ? null : values.fieldId}
                    onValueChange={(value) => {
                      if (typeof value === "string") {
                        change({ fieldId: value });
                      }
                    }}
                  >
                    <SelectTrigger
                      id={idOf("fieldId")}
                      aria-labelledby={`${idOf("fieldId")}-label`}
                      aria-invalid={invalid("fieldId")}
                      aria-describedby={described("fieldId")}
                      className="min-w-0 flex-1"
                    >
                      <SelectValue placeholder={t("fieldPlaceholder")}>
                        {() =>
                          fields.find((field) => field.id === values.fieldId)
                            ?.name ?? t("fieldPlaceholder")
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {fieldItems.map((item) => (
                          <SelectItem key={item.value} value={item.value}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setAddFieldOpen(true)}
                >
                  <PlusIcon aria-hidden="true" />
                  {t("addField")}
                </Button>
              </div>
              {errorLine("fieldId")}
            </div>

            {/* Players per side */}
            <div className="flex flex-col gap-2">
              <span
                id={`${idOf("playersPerSide")}-label`}
                className="type-label"
              >
                {t("perSide")}
              </span>
              <ToggleGroup
                id={idOf("playersPerSide")}
                aria-labelledby={`${idOf("playersPerSide")}-label`}
                aria-describedby={described(
                  "playersPerSide",
                  formatLocked ? `${idOf("playersPerSide")}-locked` : undefined,
                )}
                value={[String(values.playersPerSide)]}
                disabled={formatLocked}
                onValueChange={(picked) => {
                  const next = Number(picked[0]);
                  if (picked.length > 0 && next !== values.playersPerSide) {
                    changePerSide(next);
                  }
                }}
              >
                {PLAYERS_PER_SIDE.map((count) => (
                  <ToggleGroupItem key={count} value={String(count)}>
                    {count}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              {formatLocked ? (
                <p
                  id={`${idOf("playersPerSide")}-locked`}
                  className="text-text-muted type-small"
                >
                  {t("formatLocked")}
                </p>
              ) : undefined}
              {errorLine("playersPerSide")}
            </div>

            {/* Formation */}
            <div className="flex flex-col gap-2">
              <span id={`${idOf("formation")}-label`} className="type-label">
                {t("formation")}
              </span>
              <ToggleGroup
                id={idOf("formation")}
                aria-labelledby={`${idOf("formation")}-label`}
                aria-describedby={described(
                  "formation",
                  `${idOf("formation")}-help`,
                )}
                value={[values.formation]}
                onValueChange={(picked) => {
                  const next = picked[0];
                  if (typeof next === "string") {
                    change({ formation: next });
                  }
                }}
              >
                {formations.map((formation) => (
                  <ToggleGroupItem key={formation} value={formation}>
                    {formation}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <p
                id={`${idOf("formation")}-help`}
                className="text-text-muted type-small"
              >
                {t("formationHelp")}
              </p>
              {errorLine("formation")}
            </div>

            {/* Under 768 the preview sits right under the formation chips. */}
            <div className="md:hidden">{preview}</div>

            {/* Spots */}
            <div className="flex flex-col gap-2">
              <label htmlFor={idOf("playerLimit")} className="type-label">
                {t("spots")}
              </label>
              <Input
                id={idOf("playerLimit")}
                type="number"
                inputMode="numeric"
                min={2 * values.playersPerSide}
                max={3 * values.playersPerSide}
                step={1}
                value={
                  values.playerLimit === 0 ? "" : String(values.playerLimit)
                }
                onChange={(event) => {
                  const next = Number.parseInt(event.target.value, 10);
                  change({ playerLimit: Number.isNaN(next) ? 0 : next });
                }}
                className="max-w-40"
                aria-invalid={invalid("playerLimit")}
                aria-describedby={described(
                  "playerLimit",
                  `${idOf("playerLimit")}-help`,
                )}
              />
              <p
                id={`${idOf("playerLimit")}-help`}
                className="text-text-muted type-small"
              >
                {t("spotsHelp", {
                  n: values.playersPerSide,
                  twoN: 2 * values.playersPerSide,
                })}
              </p>
              {errorLine("playerLimit")}
            </div>

            {/* Price and field cost */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <label htmlFor={idOf("price")} className="type-label">
                  {t("price")}
                </label>
                <Input
                  id={idOf("price")}
                  inputMode="decimal"
                  autoComplete="off"
                  value={values.price}
                  onChange={(event) => change({ price: event.target.value })}
                  aria-invalid={invalid("price")}
                  aria-describedby={described("price", `${idOf("price")}-help`)}
                />
                <p
                  id={`${idOf("price")}-help`}
                  className="text-text-muted type-small"
                >
                  {t("priceHelp")}
                </p>
                {errorLine("price")}
              </div>
              <div className="flex flex-col gap-2">
                <label htmlFor={idOf("fieldCost")} className="type-label">
                  {t("fieldCost")}
                </label>
                <Input
                  id={idOf("fieldCost")}
                  inputMode="decimal"
                  autoComplete="off"
                  value={values.fieldCost}
                  onChange={(event) =>
                    change({ fieldCost: event.target.value })
                  }
                  aria-invalid={invalid("fieldCost")}
                  aria-describedby={described(
                    "fieldCost",
                    `${idOf("fieldCost")}-help`,
                  )}
                />
                <p
                  id={`${idOf("fieldCost")}-help`}
                  className="text-text-muted type-small"
                >
                  {t("fieldCostHelp")}
                </p>
                {errorLine("fieldCost")}
              </div>
            </div>

            {/* Payment: pay later, or pay first with a hold (spec 0008, AC-30) */}
            <div className="flex flex-col gap-2">
              <span
                id={`${idOf("paymentTiming")}-label`}
                className="type-label"
              >
                {t("payment")}
              </span>
              <ToggleGroup
                id={idOf("paymentTiming")}
                aria-labelledby={`${idOf("paymentTiming")}-label`}
                aria-describedby={`${idOf("paymentTiming")}-help`}
                value={[values.paymentTiming]}
                onValueChange={(picked) => {
                  const next = PAYMENT_TIMINGS.find(
                    (timing) => timing === picked[0],
                  );
                  if (next !== undefined) {
                    change({ paymentTiming: next });
                  }
                }}
              >
                {PAYMENT_TIMINGS.map((timing) => (
                  <ToggleGroupItem key={timing} value={timing}>
                    {t(`paymentTiming.${timing}`)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <p
                id={`${idOf("paymentTiming")}-help`}
                className="text-text-muted type-small"
              >
                {t(`paymentTimingHelp.${values.paymentTiming}`)}
              </p>
            </div>
            {values.paymentTiming === "first" ? (
              <div className="flex flex-col gap-2">
                <span
                  id={`${idOf("holdMinutes")}-label`}
                  className="type-label"
                >
                  {t("hold")}
                </span>
                <Select
                  items={HOLD_MINUTES.map((minutes) => ({
                    value: String(minutes),
                    label: t("holdOption", { minutes }),
                  }))}
                  value={String(values.holdMinutes)}
                  onValueChange={(value) => {
                    if (typeof value === "string") {
                      change({ holdMinutes: Number(value) });
                    }
                  }}
                >
                  <SelectTrigger
                    id={idOf("holdMinutes")}
                    aria-labelledby={`${idOf("holdMinutes")}-label`}
                    aria-invalid={invalid("holdMinutes")}
                    aria-describedby={described(
                      "holdMinutes",
                      `${idOf("holdMinutes")}-help`,
                    )}
                    className="w-full max-w-60"
                  >
                    <SelectValue>
                      {() => t("holdOption", { minutes: values.holdMinutes })}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {HOLD_MINUTES.map((minutes) => (
                        <SelectItem key={minutes} value={String(minutes)}>
                          {t("holdOption", { minutes })}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <p
                  id={`${idOf("holdMinutes")}-help`}
                  className="text-text-muted type-small"
                >
                  {t("holdHelp")}
                </p>
                {errorLine("holdMinutes")}
              </div>
            ) : undefined}

            {/* Free leaving ends this many hours before kickoff (spec 0011, AC-1) */}
            <div className="flex flex-col gap-2">
              <label htmlFor={idOf("cancelHours")} className="type-label">
                {t("cancelHours")}
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <Input
                  id={idOf("cancelHours")}
                  type="number"
                  inputMode="numeric"
                  min={CANCEL_HOURS.min}
                  max={CANCEL_HOURS.max}
                  step={1}
                  value={
                    Number.isNaN(values.cancelHours)
                      ? ""
                      : String(values.cancelHours)
                  }
                  onChange={(event) =>
                    change({
                      cancelHours:
                        event.target.value === ""
                          ? Number.NaN
                          : Number(event.target.value),
                    })
                  }
                  className="max-w-40"
                  aria-invalid={invalid("cancelHours")}
                  aria-describedby={described(
                    "cancelHours",
                    `${idOf("cancelHours")}-help`,
                  )}
                />
                {cancelAt === undefined ? undefined : (
                  <span className="tabular-nums" aria-live="polite">
                    {t("cancelHoursAt", cancelAt)}
                  </span>
                )}
              </div>
              <p
                id={`${idOf("cancelHours")}-help`}
                className="text-text-muted type-small"
              >
                {t("cancelHoursHelp")}
              </p>
              {errorLine("cancelHours")}
            </div>

            {/* Switches, with the keeper hours under positions matter */}
            {(
              [
                ["positionsMatter", "positions", "positionsHelp"],
                ["repeatWeekly", "repeat", "repeatHelp"],
              ] as const
            ).map(([key, label, help]) => (
              <Fragment key={key}>
                <div className="flex items-start justify-between gap-4">
                  <span className="flex flex-col gap-1">
                    <span id={idOf(`${key}-label`)} className="type-label">
                      {t(label)}
                    </span>
                    <span
                      id={idOf(`${key}-help`)}
                      className="text-text-muted type-small"
                    >
                      {t(help)}
                    </span>
                  </span>
                  <Switch
                    className="mt-1"
                    checked={values[key]}
                    onCheckedChange={(on) => change({ [key]: on })}
                    aria-labelledby={idOf(`${key}-label`)}
                    aria-describedby={idOf(`${key}-help`)}
                  />
                </div>
                {key === "positionsMatter" && values.positionsMatter ? (
                  <div className="flex flex-col gap-2">
                    <label
                      htmlFor={idOf("keepersOpenHours")}
                      className="type-label"
                    >
                      {t("keeperHours")}
                    </label>
                    <Input
                      id={idOf("keepersOpenHours")}
                      type="number"
                      inputMode="numeric"
                      min={KEEPER_HOURS.min}
                      max={KEEPER_HOURS.max}
                      step={1}
                      value={
                        Number.isNaN(values.keepersOpenHours)
                          ? ""
                          : String(values.keepersOpenHours)
                      }
                      onChange={(event) =>
                        change({
                          keepersOpenHours:
                            event.target.value === ""
                              ? Number.NaN
                              : Number(event.target.value),
                        })
                      }
                      className="max-w-40"
                      aria-invalid={invalid("keepersOpenHours")}
                      aria-describedby={described(
                        "keepersOpenHours",
                        `${idOf("keepersOpenHours")}-help`,
                      )}
                    />
                    <p
                      id={`${idOf("keepersOpenHours")}-help`}
                      className="text-text-muted type-small"
                    >
                      {t("keeperHoursHelp")}
                    </p>
                    {errorLine("keepersOpenHours")}
                  </div>
                ) : undefined}
              </Fragment>
            ))}
          </fieldset>

          <div
            aria-live="polite"
            className="flex flex-col items-start gap-2 empty:hidden"
          >
            {top === "save" ? (
              <p className="text-danger">{t("err.save")}</p>
            ) : undefined}
            {payerNames === undefined ? undefined : (
              <p className="text-danger">
                {t("payerNotMember", { names: payerNames })}
              </p>
            )}
            {top === "changed" ? (
              <>
                <p className="text-danger">{t("err.changed")}</p>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => router.refresh()}
                >
                  {t("reload")}
                </Button>
              </>
            ) : undefined}
          </div>

          <div
            className={cn(
              "flex gap-3",
              "fixed inset-x-0 bottom-0 z-(--j-z-sticky) h-[72px] items-center border-t border-hairline bg-surface-1 px-(--j-gutter-phone)",
              "md:static md:h-auto md:border-0 md:bg-transparent md:px-0",
            )}
          >
            <Button
              type="submit"
              loading={saving}
              className="flex-1 md:flex-none"
            >
              {t(mode.kind === "new" ? "create" : "save")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={saving}
              onClick={leave}
            >
              {t("cancel")}
            </Button>
          </div>
        </form>

        <aside className="hidden md:block">
          <div className="sticky top-24">{preview}</div>
        </aside>
      </div>

      <AddFieldDialog
        open={addFieldOpen}
        onOpenChange={setAddFieldOpen}
        onAdded={(field) => {
          setFields((current) =>
            [...current, field].toSorted((a, b) =>
              a.name.localeCompare(b.name),
            ),
          );
          change({ fieldId: field.id });
        }}
      />

      <ConfirmDialog
        open={leaveOpen}
        onOpenChange={setLeaveOpen}
        title={t("leave.title")}
        body={t("leave.body")}
        safeLabel={t("leave.stay")}
        busy={false}
        choices={[
          {
            label: t("leave.confirm"),
            variant: "danger",
            onPick: () => {
              setDone(true);
              router.push(cancelHref);
            },
          },
        ]}
      />

      <ConfirmDialog
        open={asking === "apply"}
        onOpenChange={(open) => setAsking(open ? "apply" : undefined)}
        title={t("applyTo.title")}
        body={t("applyTo.body")}
        safeLabel={t("cancel")}
        busy={saving}
        choices={[
          {
            label: t("applyTo.this"),
            variant: "secondary",
            onPick: () => proceed({ ...made, applyTo: "this" }),
          },
          {
            label: t("applyTo.series"),
            variant: "secondary",
            onPick: () => proceed({ ...made, applyTo: "series" }),
          },
        ]}
      />

      <ConfirmDialog
        open={asking === "price"}
        onOpenChange={(open) => setAsking(open ? "price" : undefined)}
        title={t("priceDialog.title")}
        body={t("priceDialog.body", { count: bookedCount })}
        safeLabel={t("cancel")}
        busy={saving}
        extra={
          <p className="text-text-muted type-small">
            {t("priceDialog.everyoneHint")}
          </p>
        }
        choices={[
          {
            label: t("priceDialog.newOnly"),
            variant: "secondary",
            onPick: () => proceed({ ...made, repriceBooked: false }),
          },
          {
            label: t("priceDialog.everyone"),
            variant: "secondary",
            onPick: () => proceed({ ...made, repriceBooked: true }),
          },
        ]}
      />

      <ConfirmDialog
        open={asking === "spots"}
        onOpenChange={(open) => setAsking(open ? "spots" : undefined)}
        title={t("spotsDialog.title", { count: movers.length })}
        body={t("spotsDialog.body")}
        safeLabel={t("cancel")}
        busy={saving}
        extra={
          <div className="flex flex-col gap-2">
            {bookedChanged ? (
              <p role="alert" className="text-danger">
                {t("spotsDialog.changed")}
              </p>
            ) : undefined}
            <ul className="list-disc ps-6">
              {movers.map((mover) => (
                <li key={mover.bookingId}>{mover.name}</li>
              ))}
            </ul>
            {mode.kind === "edit" && mode.cutoffPassed ? (
              <p className="font-semibold">{t("spotsDialog.onTheirWay")}</p>
            ) : undefined}
          </div>
        }
        choices={
          movers.length === 0
            ? []
            : [
                {
                  label: t("spotsDialog.confirm"),
                  variant: "danger",
                  onPick: () =>
                    proceed({
                      ...made,
                      moveBookingIds: movers.map((mover) => mover.bookingId),
                    }),
                },
              ]
        }
      />
    </div>
  );
}

const CUTOFF_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CUTOFF_START = /^\d{2}:\d{2}$/;

/**
 * The weekday, day, month and time free leaving ends: the typed club date
 * and start minus the hours, read as club time. Undefined when the date,
 * start or hours are not usable. Pure.
 */
function cutoffWords(
  localDate: string,
  localStart: string,
  hours: number,
  locale: string,
):
  | {
      readonly weekday: string;
      readonly day: string;
      readonly month: string;
      readonly time: string;
    }
  | undefined {
  // Check the shapes first: the parser reads "T:00Z" (both fields blank) as
  // 1 Jan 2000, not as an invalid date.
  if (!CUTOFF_DATE.test(localDate) || !CUTOFF_START.test(localStart)) {
    return undefined;
  }
  const start = new Date(`${localDate}T${localStart}:00Z`);
  if (
    Number.isNaN(start.getTime()) ||
    !Number.isInteger(hours) ||
    hours < CANCEL_HOURS.min ||
    hours > CANCEL_HOURS.max
  ) {
    return undefined;
  }
  const words = dateWords(
    new Date(start.getTime() - hours * 3_600_000),
    "UTC",
    locale,
  );
  return {
    weekday: words.weekdayShort,
    day: words.day,
    month: words.monthShort,
    time: words.time,
  };
}
