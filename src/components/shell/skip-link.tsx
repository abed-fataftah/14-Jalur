import { useTranslations } from "next-intl";

/** The first stop for the Tab key: jumps past the top bar to the page itself. */
export function SkipLink() {
  const t = useTranslations("shell");

  return (
    <a
      href="#main"
      className="sr-only z-(--j-z-toast) rounded-md bg-highlight text-on-highlight type-label focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:inline-flex focus:h-11 focus:items-center focus:px-4"
    >
      {t("skip")}
    </a>
  );
}
