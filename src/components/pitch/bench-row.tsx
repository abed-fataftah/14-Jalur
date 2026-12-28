import type { ReactNode } from "react";
import { useTranslations } from "next-intl";

type BenchRowProps = {
  /** The bench places in slot order, each already drawn as a card or a spot. */
  readonly items: readonly {
    readonly slotNo: number;
    readonly node: ReactNode;
  }[];
};

/** The places over a full pitch, in a row under it. */
export function BenchRow({ items }: BenchRowProps) {
  const t = useTranslations("pitch");

  if (items.length === 0) {
    return undefined;
  }

  return (
    <section
      aria-label={t("bench")}
      className="flex flex-col items-center gap-2"
    >
      <h3 className="text-text-muted type-label">{t("bench")}</h3>
      <ol className="flex flex-wrap justify-center gap-3">
        {items.map((item) => (
          <li key={item.slotNo} className="flex" data-slot-no={item.slotNo}>
            {item.node}
          </li>
        ))}
      </ol>
    </section>
  );
}
