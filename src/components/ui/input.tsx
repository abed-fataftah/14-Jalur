import * as React from "react";
import { Input as InputPrimitive } from "@base-ui/react/input";
import { cn } from "cn";

/** A text field, 48 high. Put the label above it and any error under it (design.md section 8). */
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "h-12 w-full min-w-0 rounded-sm border border-edge bg-surface-2 px-3.5 text-base text-text transition-[border-color] duration-(--dur-fast-2) ease-(--ease-standard) outline-none placeholder:text-text-muted focus-visible:border-highlight disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
