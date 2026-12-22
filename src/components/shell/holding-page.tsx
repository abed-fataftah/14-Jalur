import Link from "next/link";
import { useTranslations } from "next-intl";
import { buttonVariants } from "@/components/ui/button";

type HoldingPageProps = {
  readonly titleKey: "me.title" | "signIn.title";
  readonly bodyKey: "me.body" | "signIn.body";
};

/** A page that is not built yet: one line of what is missing and one button back (design.md section 8). */
export function HoldingPage({ titleKey, bodyKey }: HoldingPageProps) {
  const t = useTranslations("holding");

  return (
    <div className="flex flex-col items-start gap-3">
      <h1 className="type-title md:type-display">{t(titleKey)}</h1>
      <p className="max-w-prose text-text-muted">{t(bodyKey)}</p>
      <Link href="/" className={buttonVariants({ className: "mt-3" })}>
        {t("back")}
      </Link>
    </div>
  );
}
