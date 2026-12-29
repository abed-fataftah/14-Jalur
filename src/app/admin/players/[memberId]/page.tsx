import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { TextLink } from "@/components/text-link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ActivitySection } from "@/features/activity/components/activity-section";
import { PlayerRecordView } from "@/features/cancellations/components/player-record";
import { getPlayerRecord } from "@/features/cancellations/queries";
import {
  MergeCandidate,
  UndoMergeButton,
} from "@/features/players/components/merge-buttons";
import { MovePhone } from "@/features/players/components/move-phone";
import { RoleControls } from "@/features/players/components/role-controls";
import { getPlayer, listPlayers } from "@/features/players/queries";
import { getSignInSettings } from "@/features/sign-in/queries";
import { adminGate, holdsPower, isOwner } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("players");
  return { title: t("title"), robots: { index: false, follow: false } };
}

const ROW =
  "flex min-h-14 items-center justify-between gap-4 border-b border-hairline py-2";
const UUID = /^[0-9a-f-]{36}$/i;

// One player (spec 0004, AC-12, AC-13 and AC-18): the owner and helpers with
// the players power see it. Only the owner sees the full phone and the role
// and power controls. Merging another record into this one (AC-16) is for
// both; undoing a merge (AC-17) is for the owner. The Activity section
// (spec 0007, AC-5) holds every recorded change about this person and any
// record merged into them. The player record (spec 0011, AC-13) shows to
// the owner and helpers with bookings; a helper with bookings but not
// players sees only the record.
export default async function PlayerPage({
  params,
  searchParams,
}: PageProps<"/admin/players/[memberId]">) {
  const { memberId } = await params;
  const query = await searchParams;
  const mergeSearch =
    typeof query.merge === "string" && query.merge.trim() !== ""
      ? query.merge.trim().slice(0, 40)
      : undefined;
  const recordPage =
    typeof query.record === "string" && /^\d{1,4}$/.test(query.record)
      ? Number(query.record)
      : 0;
  const caller = await getCaller();
  const gate = adminGate(caller, `/admin/players/${memberId}`, [
    "players",
    "bookings",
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

  const valid = UUID.test(memberId);
  const [player, record] = await Promise.all([
    valid ? getPlayer(gate.caller, memberId) : undefined,
    valid && holdsPower(gate.caller, "bookings")
      ? getPlayerRecord(gate.caller, memberId, recordPage)
      : undefined,
  ]);
  const t = await getTranslations("players");
  const tRecord = await getTranslations("cancellations.record");
  const recordView =
    record === undefined ? undefined : (
      <PlayerRecordView
        record={record}
        lists={["no_shows", "late_drops", "late_payments", "played"]}
        intro={tRecord("intro", { name: record.displayName })}
        path={`/admin/players/${memberId}`}
        linkGames
      />
    );
  if (player === undefined) {
    if (recordView === undefined || record === undefined) {
      notFound();
    }
    return (
      <div className="flex flex-col gap-8">
        <h1 className="type-title break-words md:type-display">
          {record.displayName}
        </h1>
        {recordView}
      </div>
    );
  }

  const format = await getFormatter();
  const owner = isOwner(gate.caller);
  const [settings, candidates] = await Promise.all([
    getSignInSettings(gate.caller),
    mergeSearch === undefined
      ? undefined
      : listPlayers(gate.caller, {
          search: mergeSearch,
          cursor: undefined,
          purpose: "merge",
          exceptMemberId: player.memberId,
        }),
  ]);
  const phoneShown =
    player.phone ??
    (player.last4 === undefined
      ? t("noPhone")
      : t("last4", { digits: player.last4 }));

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col items-start gap-2">
        <TextLink href="/admin/players">{t("back")}</TextLink>
        <h1 className="type-title break-words md:type-display">
          {player.displayName}
        </h1>
      </div>

      <dl className="max-w-xl">
        <div className={ROW}>
          <dt className="text-text-muted">{t("detail.phone")}</dt>
          <dd className="text-right tabular-nums">{phoneShown}</dd>
        </div>
        <div className={ROW}>
          <dt className="text-text-muted">{t("detail.kind")}</dt>
          <dd className="text-right">{t(`kind.${player.kind}`)}</dd>
        </div>
        <div className={ROW}>
          <dt className="text-text-muted">{t("detail.role")}</dt>
          <dd className="text-right">{t(`role.${player.role}`)}</dd>
        </div>
        <div className={ROW}>
          <dt className="text-text-muted">{t("detail.status")}</dt>
          <dd className="text-right">{t(`status.${player.status}`)}</dd>
        </div>
      </dl>

      {owner && player.role !== "owner" ? (
        <RoleControls
          key={`${player.role}:${player.powers.join(",")}`}
          memberId={player.memberId}
          role={player.role}
          canChangeRole={
            player.kind === "account" && player.status === "active"
          }
          powers={player.powers}
        />
      ) : undefined}

      {owner && player.role !== "owner" ? (
        <MovePhone
          memberId={player.memberId}
          personId={player.personId}
          displayName={player.displayName}
          oldLast4={player.last4}
          allowedCountries={settings.allowedCountries}
        />
      ) : undefined}

      {recordView}

      <section
        aria-labelledby="role-history"
        className="flex max-w-xl flex-col"
      >
        <h2 id="role-history" className="mb-2 type-h2">
          {t("history.title")}
        </h2>
        {player.roleChanges.length === 0 ? (
          <p className="text-text-muted">{t("history.empty")}</p>
        ) : (
          <ul>
            {player.roleChanges.map((change) => (
              <li key={change.id} className={ROW}>
                <span>
                  {t("history.line", {
                    from: t(`role.${change.oldRole}`),
                    to: t(`role.${change.newRole}`),
                  })}
                </span>
                <time
                  dateTime={change.at}
                  className="text-text-muted type-small"
                >
                  {format.dateTime(new Date(change.at), {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section
        aria-labelledby="merge-title"
        className="flex max-w-xl flex-col gap-3"
      >
        <h2 id="merge-title" className="type-h2">
          {t("merge.title")}
        </h2>
        <p className="text-text-muted">{t("merge.body")}</p>
        <form role="search" className="flex items-end gap-2">
          <div className="flex flex-1 flex-col gap-2">
            <label htmlFor="merge-search" className="type-label">
              {t("merge.search")}
            </label>
            <Input
              id="merge-search"
              name="merge"
              type="search"
              defaultValue={mergeSearch}
              autoComplete="off"
            />
          </div>
          <Button type="submit" variant="secondary">
            {t("merge.submit")}
          </Button>
        </form>
        {candidates === undefined ? undefined : candidates.rows.length === 0 ? (
          <p aria-live="polite" className="text-text-muted">
            {t("merge.empty")}
          </p>
        ) : (
          <ul aria-live="polite" className="border-t border-hairline">
            {candidates.rows.map((row) => (
              <li
                key={row.memberId}
                className="flex flex-col gap-2 border-b border-hairline py-3"
              >
                <span>
                  <span className="font-semibold">{row.displayName}</span>{" "}
                  <span className="text-text-muted type-small">
                    {[
                      row.last4 === undefined
                        ? t("noPhone")
                        : t("last4", { digits: row.last4 }),
                      t(`kind.${row.kind}`),
                    ].join(" · ")}
                  </span>
                </span>
                <MergeCandidate
                  memberId={player.memberId}
                  keepPersonId={player.personId}
                  keepName={player.displayName}
                  mergePersonId={row.personId}
                  mergeName={row.displayName}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="merges-live" className="flex max-w-xl flex-col">
        <h2 id="merges-live" className="mb-2 type-h2">
          {t("merge.live")}
        </h2>
        {player.merges.length === 0 ? (
          <p className="text-text-muted">{t("merge.none")}</p>
        ) : (
          <ul>
            {player.merges.map((merge) => (
              <li
                key={merge.mergeId}
                className="flex flex-col gap-2 border-b border-hairline py-3"
              >
                <span className="flex items-center justify-between gap-4">
                  <span>{merge.mergedDisplayName}</span>
                  <time
                    dateTime={merge.at}
                    className="text-text-muted type-small"
                  >
                    {format.dateTime(new Date(merge.at), {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </time>
                </span>
                {owner ? (
                  <UndoMergeButton
                    memberId={player.memberId}
                    mergeId={merge.mergeId}
                    mergedName={merge.mergedDisplayName}
                  />
                ) : undefined}
              </li>
            ))}
          </ul>
        )}
      </section>

      <ActivitySection
        caller={gate.caller}
        filter={{ familyPersonId: player.personId }}
        showGame
      />
    </div>
  );
}
