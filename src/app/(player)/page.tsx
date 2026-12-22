import { getTranslations } from "next-intl/server";

export default async function HomePage() {
  const t = await getTranslations("home");

  return (
    <div className="flex flex-col gap-3">
      <h1 className="type-title md:type-display">{t("title")}</h1>
      <p className="max-w-prose text-text-muted">{t("body")}</p>
    </div>
  );
}
