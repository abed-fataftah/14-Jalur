import Link from "next/link";
import { getTranslations } from "next-intl/server";

export default async function NotFound() {
  const t = await getTranslations("notFound");

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-4 px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
      <p className="text-foreground/70">{t("body")}</p>
      <div>
        <Link href="/" className="font-medium underline underline-offset-4">
          {t("home")}
        </Link>
      </div>
    </main>
  );
}
