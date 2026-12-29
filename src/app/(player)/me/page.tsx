import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PlayerCard } from "@/components/pitch/player-card";
import { Button } from "@/components/ui/button";
import { TextLink } from "@/components/text-link";
import { PlayerRecordView } from "@/features/cancellations/components/player-record";
import { getMyRecord } from "@/features/cancellations/queries";
import { signOut } from "@/features/sign-in/actions";
import { ChangeNumber } from "@/features/sign-in/components/change-number";
import { getSignInSettings } from "@/features/sign-in/queries";
import { getCaller } from "@/lib/auth/caller";
import { signInPath } from "@/lib/auth/safe-next";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("me");
  return { title: t("title"), robots: { index: false, follow: false } };
}

const ROW =
  "flex min-h-14 items-center justify-between gap-4 border-b border-hairline py-2";

// Me (pages/me.md): the caller's card and details. Photo, games and editing
// come with features 16 and 7. A visitor or an unfinished person signs in
// (or finishes) first and comes back here. Their own no shows and late
// drops show with the game dates (spec 0011, AC-14).
export default async function MePage({ searchParams }: PageProps<"/me">) {
  const query = await searchParams;
  const recordPage =
    typeof query.record === "string" && /^\d{1,4}$/.test(query.record)
      ? Number(query.record)
      : 0;
  const caller = await getCaller();
  if (caller.kind !== "person") {
    redirect(signInPath("/me"));
  }

  const [t, settings, record] = await Promise.all([
    getTranslations(),
    getSignInSettings(caller),
    getMyRecord(caller, recordPage),
  ]);
  const position = t(`role.${caller.favouritePosition}`);

  return (
    <div className="flex flex-col gap-8 lg:flex-row lg:items-start lg:gap-12">
      <div className="flex items-center gap-5 lg:w-[300px] lg:flex-none lg:flex-col lg:items-start">
        <figure
          aria-label={t("me.card", { name: caller.displayName, position })}
          className="flex-none"
        >
          <PlayerCard
            skin="gold"
            size="full"
            state="default"
            name={caller.displayName}
            spotRole={
              caller.favouritePosition === "any"
                ? undefined
                : caller.favouritePosition
            }
            photoUrl={undefined}
            gamesPlayed={undefined}
            onSelect={undefined}
          />
        </figure>
        <h1 className="type-title md:type-display lg:hidden">
          {t("me.title")}
        </h1>
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-6">
        <h1 className="hidden type-display lg:block">{t("me.title")}</h1>
        <section aria-labelledby="me-details" className="flex flex-col">
          <h2 id="me-details" className="mb-2 type-h2">
            {t("me.details.title")}
          </h2>
          <dl>
            <div className={ROW}>
              <dt className="text-text-muted">{t("me.details.name")}</dt>
              <dd className="text-right">{caller.displayName}</dd>
            </div>
            <div className={ROW}>
              <dt className="text-text-muted">{t("me.details.position")}</dt>
              <dd className="text-right">{position}</dd>
            </div>
            <div className={ROW}>
              <dt className="text-text-muted">{t("me.details.phone")}</dt>
              <dd className="text-right tabular-nums">{caller.phone}</dd>
            </div>
          </dl>
          <div className="mt-2 flex">
            <ChangeNumber allowedCountries={settings.allowedCountries} />
          </div>
        </section>
        <section aria-labelledby="me-money" className="flex flex-col gap-1">
          <h2 id="me-money" className="type-h2">
            {t("me.money.title")}
          </h2>
          <p className="text-text-muted">{t("me.money.body")}</p>
          <TextLink href="/me/money" className="self-start">
            {t("me.money.open")}
          </TextLink>
        </section>
        {record === undefined ? undefined : (
          <PlayerRecordView
            record={record}
            lists={["no_shows", "late_drops"]}
            intro={t("cancellations.record.introMe")}
            path="/me"
            linkGames={false}
          />
        )}
        <form action={signOut}>
          <Button
            type="submit"
            variant="secondary"
            className="w-full md:w-auto"
          >
            {t("me.signOut")}
          </Button>
        </form>
      </div>
    </div>
  );
}
