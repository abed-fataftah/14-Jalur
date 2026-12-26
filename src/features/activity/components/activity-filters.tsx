"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { searchActivityActors } from "../actions";
import type { ActivityArea } from "../schemas";

/** One choice in the who filter: a member, the system, or before records began. */
type WhoChoice = { readonly value: string; readonly label: string };

type ActivityFiltersProps = {
  /** The areas this caller reads; the area chips offer only these. */
  readonly areas: readonly ActivityArea[];
  readonly area: ActivityArea | undefined;
  /** The who filter as the page read it, with its label. */
  readonly who: WhoChoice | undefined;
};

const ALL = "all";

/**
 * The feed's filters (spec 0007, AC-4): one area, and who did it (a member
 * found through the player search, "System" or "Before records began").
 * Both live in the address, so a reload or a shared link keeps them, and
 * the page reads the record again with them.
 */
export function ActivityFilters({ areas, area, who }: ActivityFiltersProps) {
  const t = useTranslations("activity");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const ids = { area: useId(), who: useId() };
  const [pending, startNavigation] = useTransition();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<readonly WhoChoice[]>([]);

  const fixed: readonly WhoChoice[] = [
    { value: "system", label: t("system") },
    { value: "unknown", label: t("beforeRecords") },
  ];
  const typed = query.trim();
  // A member search runs 300 ms after the typing stops.
  useEffect(() => {
    if (typed === "" || typed === who?.label) {
      return;
    }
    const timer = setTimeout(() => {
      void searchActivityActors({ search: typed })
        .catch(() => undefined)
        .then((result) => {
          setFound(
            result?.ok === true
              ? result.data.map((member) => ({
                  value: member.personId,
                  label:
                    member.last4 === undefined
                      ? member.displayName
                      : `${member.displayName} · ${member.last4}`,
                }))
              : [],
          );
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [typed, who?.label]);

  const lower = typed.toLowerCase();
  const items: readonly WhoChoice[] = [
    ...fixed.filter(
      (choice) => lower === "" || choice.label.toLowerCase().includes(lower),
    ),
    ...(typed === "" ? [] : found),
  ];

  const go = (key: "area" | "who", value: string | undefined) => {
    const next = new URLSearchParams(params.toString());
    if (value === undefined) {
      next.delete(key);
    } else {
      next.set(key, value);
    }
    const search = next.toString();
    startNavigation(() => {
      router.replace(search === "" ? pathname : `${pathname}?${search}`, {
        scroll: false,
      });
    });
  };

  return (
    <div
      className="flex flex-col gap-4 md:flex-row md:flex-wrap md:items-end md:gap-6"
      aria-busy={pending}
    >
      {areas.length > 1 ? (
        <div className="flex flex-col gap-2">
          <span id={ids.area} className="type-label">
            {t("feed.area")}
          </span>
          <ToggleGroup
            aria-labelledby={ids.area}
            value={[area ?? ALL]}
            onValueChange={(value) => {
              const picked = areas.find((one) => one === value[0]);
              if (value[0] === ALL || picked !== undefined) {
                go("area", picked);
              }
            }}
          >
            <ToggleGroupItem value={ALL}>{t("feed.allAreas")}</ToggleGroupItem>
            {areas.map((one) => (
              <ToggleGroupItem key={one} value={one}>
                {t(`feed.areas.${one}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      ) : undefined}

      <div className="flex max-w-sm min-w-0 flex-1 flex-col gap-2">
        <label htmlFor={ids.who} className="type-label">
          {t("feed.who")}
        </label>
        <div className="flex items-center gap-2">
          <Combobox
            items={[...items]}
            filter={null}
            itemToStringLabel={(choice: WhoChoice) => choice.label}
            isItemEqualToValue={(a: WhoChoice, b: WhoChoice) =>
              a.value === b.value
            }
            value={who ?? null}
            onValueChange={(value: WhoChoice | null) => go("who", value?.value)}
            onInputValueChange={setQuery}
          >
            <ComboboxInput
              id={ids.who}
              placeholder={t("feed.whoPlaceholder")}
              aria-describedby={`${ids.who}-help`}
            />
            <ComboboxContent>
              <ComboboxEmpty>{t("feed.noMatch")}</ComboboxEmpty>
              <ComboboxList>
                {(choice: WhoChoice) => (
                  <ComboboxItem key={choice.value} value={choice}>
                    {choice.label}
                  </ComboboxItem>
                )}
              </ComboboxList>
            </ComboboxContent>
          </Combobox>
          {who === undefined ? undefined : (
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label={t("feed.clearWho")}
              onClick={() => go("who", undefined)}
            >
              <XIcon aria-hidden="true" />
            </Button>
          )}
        </div>
        <p id={`${ids.who}-help`} className="text-text-muted type-small">
          {t("feed.whoHelp")}
        </p>
      </div>
    </div>
  );
}
