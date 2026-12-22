"use client";

import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

// Choice chips (design.md section 7). Picked: yellow fill with dark text and a tick.
const toggleVariants = cva(
  "group/toggle relative inline-flex items-center justify-center gap-1.5 rounded-full border border-edge bg-transparent type-label whitespace-nowrap text-text transition-[background-color,border-color,color] duration-(--dur-fast-2) ease-(--ease-standard) outline-none hover:border-text-muted disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-danger data-[pressed]:border-highlight data-[pressed]:bg-highlight data-[pressed]:text-on-highlight [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "",
      },
      size: {
        default: "h-11 min-w-11 px-4",
        // 40 high on screen, with a 44 high touch area (used in sign in).
        compact:
          "h-10 min-w-11 px-3.5 after:absolute after:-inset-y-0.5 after:inset-x-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

/** One chip that is on or off. */
function Toggle({
  className,
  variant = "default",
  size = "default",
  ...props
}: TogglePrimitive.Props & VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Toggle, toggleVariants };
