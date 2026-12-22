import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

// 24 high. A status badge always carries an icon and a word, never colour alone.
const badgeVariants = cva(
  "group/badge inline-flex h-6 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border px-2.5 text-[13px] leading-none font-semibold whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3.5",
  {
    variants: {
      variant: {
        neutral: "border-edge bg-surface-2 text-text",
        highlight: "border-highlight bg-highlight text-on-highlight",
        success: "border-success bg-surface-2 text-success",
        warning: "border-warning bg-surface-2 text-warning",
        danger: "border-danger bg-surface-2 text-danger",
      },
    },
    defaultVariants: {
      variant: "neutral",
    },
  },
);

/** A small label for a status or a count. */
function Badge({
  className,
  variant = "neutral",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props,
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  });
}

export { Badge, badgeVariants };
