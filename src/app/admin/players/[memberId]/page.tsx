import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { TextLink } from "@/components/text-link";
import { MovePhone } from "@/features/players/components/move-phone";
import { RoleControls } from "@/features/players/components/role-controls";
import { getPlayer } from "@/features/players/queries";
import { getSignInSettings } from "@/features/sign-in/queries";
import { adminGate, isOwner } from "@/lib/auth/admin-gate";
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
// and power controls.
export default async function PlayerPage({
  params,
}: PageProps<"/admin/players/[memberId]">) {
  const { memberId } = await params;
  const caller = await getCaller();
  const gate = adminGate(caller, `/admin/players/${memberId}`, "players");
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

  const player = UUID.test(memberId)
    ? await getPlayer(gate.caller, memberId)
    : undefined;
  if (player === undefined) {
    notFound();
  }

  const t = await getTranslations("players");
  const format = await getFormatter();
  const owner = isOwner(gate.caller);
  const settings = await getSignInSettings(gate.caller);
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
    </div>
  );
}
