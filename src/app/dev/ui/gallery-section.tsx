import type { ReactNode } from "react";
import { cn } from "cn";

type GallerySectionProps = {
  readonly title: string;
  readonly className?: string;
  readonly children: ReactNode;
};

/** One labelled panel of the gallery. */
export function GallerySection({
  title,
  className,
  children,
}: GallerySectionProps) {
  return (
    <section
      aria-label={title}
      className={cn(
        "flex min-w-0 flex-col gap-4 rounded-lg border border-hairline bg-surface-1 p-5 md:p-6",
        className,
      )}
    >
      <h2 className="type-h3">{title}</h2>
      {children}
    </section>
  );
}
