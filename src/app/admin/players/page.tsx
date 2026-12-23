import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "lucide-react";
import { SupportScreen } from "@/components/shell/support-screen";
import { TextLink } from "@/components/text-link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { listPlayers, type PlayersCursor } from "@/features/players/queries";
import { adminGate } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("players");
  return { title: t("title"), robots: { index: false, follow: false } };
}

const UUID = /^[0-9a-f-]{36}$/i;

function one(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function cursorFrom(
  key: string | undefined,
  id: string | undefined,
): PlayersCursor | undefined {
  return key !== undefined && id !== undefined && UUID.test(id)
    ? { key, memberId: id }
    : undefined;
}

function pageHref(search: string | undefined, cursor: PlayersCursor): string {
  const params = new URLSearchParams();
  if (search !== undefined) {
    params.set("q", search);
  }
  params.set("after", cursor.key);
  params.set("id", cursor.memberId);
  return `/admin/players?${params.toString()}`;
}

// The players list (spec 0004, AC-14 and AC-18): the owner and helpers with
// the players power. Display name and the last 4 digits only.
export default async function PlayersPage({
  searchParams,
}: PageProps<"/admin/players">) {
  const caller = await getCaller();
  const gate = adminGate(caller, "/admin/players", "players");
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

  const params = await searchParams;
  const search = one(params.q)?.slice(0, 40);
  const cursor = cursorFrom(one(params.after), one(params.id));
  const page = await listPlayers(gate.caller, {
    search,
    cursor,
    purpose: "list",
  });
  const t = await getTranslations("players");

  return (
    <div className="flex flex-col gap-5">
      <h1 className="type-title md:type-display">{t("title")}</h1>

      <form
        role="search"
        action="/admin/players"
        className="flex max-w-xl items-end gap-2"
      >
        <div className="flex flex-1 flex-col gap-2">
          <label htmlFor="players-search" className="type-label">
            {t("search.label")}
          </label>
          <Input
            id="players-search"
            name="q"
            type="search"
            defaultValue={search}
            autoComplete="off"
          />
        </div>
        <Button type="submit" variant="secondary">
          {t("search.submit")}
        </Button>
      </form>

      <p aria-live="polite" className="text-text-muted type-small">
        {page.rows.length === 0
          ? t("empty")
          : t("count", { count: page.rows.length })}
      </p>

      {page.rows.length === 0 ? undefined : (
        <ul className="flex flex-col border-t border-hairline">
          {page.rows.map((row) => (
            <li key={row.memberId} className="border-b border-hairline">
              <Link
                href={`/admin/players/${row.memberId}`}
                className="flex min-h-14 items-center gap-3 py-2 hover:bg-surface-1"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-semibold">
                    {row.displayName}
                  </span>
                  <span className="text-text-muted type-small">
                    {[
                      row.last4 === undefined
                        ? t("noPhone")
                        : t("last4", { digits: row.last4 }),
                      t(`kind.${row.kind}`),
                      row.role === "player" ? undefined : t(`role.${row.role}`),
                      row.status === "active"
                        ? undefined
                        : t(`status.${row.status}`),
                    ]
                      .filter((part) => part !== undefined)
                      .join(" · ")}
                  </span>
                </span>
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-5 flex-none text-text-muted"
                />
              </Link>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap gap-4">
        {cursor === undefined ? undefined : (
          <TextLink
            href={
              search === undefined
                ? "/admin/players"
                : `/admin/players?q=${encodeURIComponent(search)}`
            }
          >
            {t("first")}
          </TextLink>
        )}
        {page.next === undefined ? undefined : (
          <TextLink href={pageHref(search, page.next)}>{t("next")}</TextLink>
        )}
      </div>
    </div>
  );
}
