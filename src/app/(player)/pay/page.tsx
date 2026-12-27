import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { HoldCountdown } from "@/features/payments/components/hold-countdown";
import { PayScreen } from "@/features/payments/components/pay-screen";
import { targetsFromCover } from "@/features/payments/lib/states";
import { getClubQr, getPayScreen } from "@/features/payments/queries";
import { MAX_TARGETS, payAddressSchema } from "@/features/payments/schemas";
import { getCaller } from "@/lib/auth/caller";
import { signInPath } from "@/lib/auth/safe-next";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("payments.pay");
  return { title: t("title"), robots: { index: false, follow: false } };
}

function one(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

// The pay screen (spec 0008, AC-1 to AC-6, AC-22). /pay?booking=<id> opens on
// that booking; /pay alone on "My balance"; ?person=<id> is an admin with
// payments attaching a receipt for a player; ?cover=... is "Send again".
export default async function PayPage({ searchParams }: PageProps<"/pay">) {
  const query = await searchParams;
  const caller = await getCaller();
  if (caller.kind !== "person") {
    const back = new URLSearchParams(
      Object.entries(query).flatMap(([key, value]) =>
        typeof value === "string" ? [[key, value]] : [],
      ),
    ).toString();
    redirect(signInPath(back === "" ? "/pay" : `/pay?${back}`));
  }

  const address = payAddressSchema.safeParse({
    booking: one(query.booking),
    person: one(query.person),
  });
  const { booking, person } = address.success ? address.data : {};
  const cover = targetsFromCover(query.cover, MAX_TARGETS);
  const coverBooking = cover.find((target) => target.kind === "booking");

  const first = await getPayScreen(
    caller,
    booking ??
      (coverBooking?.kind === "booking" ? coverBooking.bookingId : undefined),
    person,
    cover.length === 0 ? undefined : cover,
  );
  // A "Send again" whose targets no longer fit opens on the defaults.
  const read =
    first.ok && first.data.targets.length === 0
      ? await getPayScreen(caller, booking, person)
      : first;

  if (!read.ok) {
    return (
      <SupportScreen
        kind="noAccess"
        viewer={toViewer(caller)}
        onRetry={undefined}
      />
    );
  }

  const [t, tHold, qr, { currency, timeZone }] = await Promise.all([
    getTranslations("payments.pay"),
    getTranslations("payments.hold"),
    read.data.hasQr ? getClubQr(caller) : Promise.resolve(undefined),
    getClubSettings(),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="type-title md:type-display">
          {read.data.isSelf
            ? t("title")
            : t("titleFor", { name: read.data.senderName })}
        </h1>
        <p className="max-w-prose text-text-muted">
          {read.data.isSelf
            ? t("intro")
            : t("introFor", { name: read.data.senderName })}
        </p>
        {read.data.bookingFreed ? (
          <p
            role="status"
            className="max-w-prose rounded-md border border-warning bg-surface-1 p-4"
          >
            {tHold("freed")}
          </p>
        ) : undefined}
        {read.data.hold === undefined ? undefined : (
          <HoldCountdown
            key={`${read.data.hold.holdUntil}:${read.data.hold.secondsLeft}`}
            secondsLeft={read.data.hold.secondsLeft}
          />
        )}
      </div>
      <PayScreen
        screen={read.data}
        qr={qr}
        currency={currency}
        timeZone={timeZone}
        initialTargets={read.data.targets.map((view) => view.target)}
        senderPersonId={read.data.isSelf ? undefined : read.data.senderPersonId}
        doneHref={read.data.isSelf ? "/me/money" : "/admin/payments"}
      />
    </div>
  );
}
