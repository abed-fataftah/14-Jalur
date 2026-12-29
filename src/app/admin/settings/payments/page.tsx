import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { CancelSettingsForm } from "@/features/cancellations/components/cancel-settings-form";
import { cancelSettings } from "@/features/cancellations/queries";
import { PaymentSettingsForm } from "@/features/payments/components/payment-settings-form";
import { PaymentsTabs } from "@/features/payments/components/payments-tabs";
import { getPaymentSettings } from "@/features/payments/queries";
import { NoticeSettingsForm } from "@/features/notices/components/notice-settings-form";
import { noticeSettings } from "@/features/notices/queries";
import { WaitlistSettingsForm } from "@/features/waitlist/components/waitlist-settings-form";
import { waitlistSettings } from "@/features/waitlist/queries";
import { getCaller } from "@/lib/auth/caller";
import { signInPath } from "@/lib/auth/safe-next";
import { toViewer } from "@/lib/auth/viewer";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("payments.settings");
  return { title: t("title") };
}

// Payment settings (spec 0008, AC-21), owner only: the club QR, payee names
// and bank details, then the notice settings (spec 0009, AC-23) and the
// waitlist settings (spec 0010, AC-25) and the cancel rules (spec 0011,
// AC-32). A helper or player sees "Owners only".
export default async function PaymentSettingsPage() {
  const caller = await getCaller();
  if (caller.kind !== "person") {
    redirect(signInPath("/admin/settings/payments"));
  }
  const [settings, notices, waitlist, cancel, t] = await Promise.all([
    getPaymentSettings(caller),
    noticeSettings(caller),
    waitlistSettings(caller),
    cancelSettings(caller),
    getTranslations("payments.settings"),
  ]);
  if (
    settings === undefined ||
    notices === undefined ||
    waitlist === undefined ||
    cancel === undefined
  ) {
    return (
      <SupportScreen
        kind="noAccess"
        viewer={toViewer(caller)}
        onRetry={undefined}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="type-title md:type-display">{t("title")}</h1>
        <p className="max-w-prose text-text-muted">{t("intro")}</p>
      </div>
      <PaymentsTabs current="settings" caller={caller} />
      <PaymentSettingsForm initial={settings} />
      <NoticeSettingsForm initial={notices} />
      <WaitlistSettingsForm initial={waitlist} />
      <CancelSettingsForm initial={cancel} />
    </div>
  );
}
