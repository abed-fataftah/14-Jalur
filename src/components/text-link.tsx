import type { ComponentProps } from "react";
import Link from "next/link";
import { cn } from "cn";

type TextLinkProps = ComponentProps<typeof Link>;

/** A link in running text: underlined, yellow on hover, with a 44 high touch area. */
export function TextLink({ className, ...props }: TextLinkProps) {
  return (
    <Link
      className={cn(
        "inline-flex min-h-11 items-center text-text underline underline-offset-4 transition-colors duration-(--dur-fast-2) ease-(--ease-standard) hover:text-highlight",
        className,
      )}
      {...props}
    />
  );
}
