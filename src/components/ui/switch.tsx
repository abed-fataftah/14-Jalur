"use client";

import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "cn";

/** An on and off switch, 44 by 26, yellow when on. Its touch area reaches 44 high. */
function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer group/switch relative inline-flex h-[26px] w-11 shrink-0 items-center rounded-full border border-edge bg-surface-2 p-0.5 transition-[background-color,border-color] duration-(--dur-fast-2) ease-(--ease-standard) outline-none after:absolute after:inset-x-0 after:-inset-y-[9px] aria-invalid:border-danger data-checked:border-highlight data-checked:bg-highlight data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-5 rounded-full bg-text transition-transform duration-(--dur-fast-2) ease-(--ease-standard) data-checked:translate-x-[18px] data-checked:bg-on-highlight"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
