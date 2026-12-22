import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { LoaderCircleIcon } from "lucide-react";

// design.md section 7. One primary (red) button per screen. Danger actions use
// red text, never a red fill. Colours change on --dur-fast-2, and a press
// scales to 98% (foundation board).
const buttonVariants = cva(
  "group/button type-button inline-flex shrink-0 items-center justify-center gap-2 rounded-md border border-transparent whitespace-nowrap transition-[background-color,border-color,color,transform] duration-(--dur-fast-2) ease-(--ease-standard) select-none active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 data-[loading]:pointer-events-none aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-5",
  {
    variants: {
      variant: {
        default:
          "bg-action text-(--j-on-action) hover:bg-action-hover active:bg-action-pressed",
        secondary: "border-edge bg-surface-2 text-text hover:border-text-muted",
        ghost: "bg-transparent text-text hover:bg-surface-2",
        danger: "border-danger bg-transparent text-danger hover:bg-surface-2",
      },
      size: {
        default: "h-12 px-5",
        dense: "h-11 px-4",
        icon: "size-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ButtonProps = ButtonPrimitive.Props &
  VariantProps<typeof buttonVariants> & {
    /** Shows a spinner beside the label and stops further presses. The label stays. */
    readonly loading?: boolean;
  };

/** The app's button. Pass `loading` while its action runs. */
function Button({
  className,
  variant = "default",
  size = "default",
  loading = false,
  disabled,
  children,
  ...props
}: ButtonProps) {
  return (
    <ButtonPrimitive
      data-slot="button"
      data-loading={loading ? "" : undefined}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      focusableWhenDisabled={loading}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    >
      {loading ? (
        <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
      ) : undefined}
      {children}
    </ButtonPrimitive>
  );
}

export { Button, buttonVariants };
