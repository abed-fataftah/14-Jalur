import "server-only";
import { holdsPower } from "@/lib/auth/admin-gate";
import type { Caller, PersonCaller } from "@/lib/auth/caller";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  ACTIVITY_ACTIONS,
  ACTIVITY_AREAS,
  MONEY_ACTIONS,
  toActivityChange,
  type ActivityAction,
  type ActivityArea,
  type ActivityChange,
  type ActivityCursor,
  type ActivityFilter,
} from "./schemas";

/** Rows a page of the record holds (AC-4). */
export const ACTIVITY_PAGE_SIZE = 30;

export type { ActivityArea } from "./schemas";

/** Who made a change. A name is read at display time, never stored. */
export type ActivityActor =
  | { readonly kind: "person"; readonly name: string | undefined }
  | { readonly kind: "system" }
  | { readonly kind: "unknown" };

/** A person a change is about: their name and the last 4 phone digits only. */
export type ActivityPerson = {
  readonly personId: string;
  readonly name: string | undefined;
  readonly last4: string | undefined;
};

/** One row of the record, ready for the screen. */
export type ActivityEntry = {
  readonly id: string;
  /** ISO time with the database's full precision (the paging cursor uses it). */
  readonly createdAt: string;
  readonly action: ActivityAction;
  readonly area: ActivityArea;
  readonly actor: ActivityActor;
  readonly game:
    | {
        readonly id: string;
        readonly startsAt: string;
        readonly fieldName: string;
      }
    | undefined;
  readonly people: readonly ActivityPerson[];
  /** Undefined when the shape does not parse: "A change that can not be shown". */
  readonly change: ActivityChange | undefined;
  readonly reason: string | undefined;
  readonly undone:
    { readonly byName: string | undefined; readonly at: string } | undefined;
  readonly imported: boolean;
  readonly canUndo: boolean;
  /** Money: the undo confirm requires a reason (AC-8). */
  readonly needsReason: boolean;
};

export type ActivityPage = {
  readonly rows: readonly ActivityEntry[];
  readonly nextCursor: ActivityCursor | undefined;
};

const EMPTY_PAGE: ActivityPage = { rows: [], nextCursor: undefined };

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function peopleOf(value: unknown): readonly ActivityPerson[] {
  return Array.isArray(value)
    ? value.flatMap((item) => {
        const person = record(item);
        const personId = textOf(person.person_id);
        return personId === undefined
          ? []
          : [
              {
                personId,
                name: textOf(person.display_name),
                last4: textOf(person.last4),
              },
            ];
      })
    : [];
}

function actionOf(value: string): ActivityAction {
  const found = ACTIVITY_ACTIONS.find((action) => action === value);
  if (found === undefined) {
    throw new Error(`activity.unexpected_action: ${value}`);
  }
  return found;
}

function areaOf(value: string): ActivityArea {
  const found = ACTIVITY_AREAS.find((area) => area === value);
  if (found === undefined) {
    throw new Error(`activity.unexpected_area: ${value}`);
  }
  return found;
}

function actorOf(kind: string, name: string | null): ActivityActor {
  if (kind === "person") {
    return { kind: "person", name: name ?? undefined };
  }
  return kind === "system" ? { kind: "system" } : { kind: "unknown" };
}

type ActivityRow = {
  readonly id: string;
  readonly created_at: string;
  readonly action: string;
  readonly area: string;
  readonly actor_kind: string;
  readonly actor_name: string | null;
  readonly game_id: string | null;
  readonly game_starts_at: string | null;
  readonly game_field_name: string | null;
  readonly people: unknown;
  readonly before: unknown;
  readonly after: unknown;
  readonly reason: string | null;
  readonly original: unknown;
  readonly undone: unknown;
  readonly imported: boolean;
  readonly can_undo: boolean;
};

/** One row of the read as an entry. Pure. */
export function toActivityEntry(row: ActivityRow): ActivityEntry {
  const action = actionOf(row.action);
  const original = row.original === null ? undefined : record(row.original);
  const undone = row.undone === null ? undefined : record(row.undone);
  return {
    id: row.id,
    createdAt: row.created_at,
    action,
    area: areaOf(row.area),
    actor: actorOf(row.actor_kind, row.actor_name),
    game:
      row.game_id === null || row.game_starts_at === null
        ? undefined
        : {
            id: row.game_id,
            startsAt: row.game_starts_at,
            fieldName: row.game_field_name ?? "",
          },
    people: peopleOf(row.people),
    change: toActivityChange(
      row.action,
      row.before,
      row.after,
      original === undefined
        ? undefined
        : {
            action: textOf(original.action) ?? "",
            before: original.before,
            after: original.after,
          },
      row.imported,
    ),
    reason: row.reason ?? undefined,
    undone:
      undone === undefined
        ? undefined
        : {
            byName: textOf(undone.actor_name),
            at: textOf(undone.created_at) ?? row.created_at,
          },
    imported: row.imported,
    canUndo: row.can_undo,
    needsReason: MONEY_ACTIONS.includes(action),
  };
}

/**
 * A page of the club's activity record, newest first (spec 0007, AC-3 to
 * AC-5). Postgres decides which rows the caller reads, from their role and
 * live powers: the owner reads everything, a helper the areas of their
 * powers, anyone else nothing. The read returns one row more than a page;
 * that row only says another page follows.
 */
export async function listActivity(
  caller: Caller,
  filter: ActivityFilter,
  cursor: ActivityCursor | undefined,
): Promise<ActivityPage> {
  if (caller.kind !== "person") {
    return EMPTY_PAGE;
  }

  const { data, error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_list_activity", {
      viewer_person_id: caller.personId,
      club_id: caller.clubId,
      game_id: filter.gameId,
      family_person_id: filter.familyPersonId,
      area: filter.area,
      actor_filter: filter.actor,
      after_created_at: cursor?.createdAt,
      after_id: cursor?.id,
      max_rows: ACTIVITY_PAGE_SIZE,
    });
  if (error) {
    throw new Error(`activity.list_failed: ${error.code}`);
  }

  const page = data.slice(0, ACTIVITY_PAGE_SIZE);
  const last = page.at(-1);
  return {
    rows: page.map(toActivityEntry),
    nextCursor:
      data.length > ACTIVITY_PAGE_SIZE && last !== undefined
        ? { createdAt: last.created_at, id: last.id }
        : undefined,
  };
}

/**
 * The areas a caller reads in the record, for the feed's area filter (AC-3):
 * the owner every area, an active helper the areas of their live powers (no
 * area maps to team yet), anyone else none. Pure. Postgres decides again on
 * every read.
 */
export function readableAreas(caller: PersonCaller): readonly ActivityArea[] {
  if (caller.status !== "active") {
    return [];
  }
  if (caller.role === "owner") {
    return ACTIVITY_AREAS;
  }
  return ACTIVITY_AREAS.filter(
    (area) => area !== "owner" && holdsPower(caller, area),
  );
}

/**
 * The club name of the person a feed filter names, to show the picked
 * choice again after a reload: their display name in the club, else
 * undefined. Only for the owner and active helpers.
 */
export async function activityActorName(
  caller: Caller,
  personId: string,
): Promise<string | undefined> {
  if (
    caller.kind !== "person" ||
    caller.status !== "active" ||
    (caller.role !== "owner" && caller.role !== "helper")
  ) {
    return undefined;
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("club_members")
    .select("display_name")
    .eq("club_id", caller.clubId)
    .eq("person_id", personId)
    .maybeSingle();
  if (error) {
    throw new Error(`activity.actor_name_failed: ${error.code}`);
  }
  return data?.display_name ?? undefined;
}
