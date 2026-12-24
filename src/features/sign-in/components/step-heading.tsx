"use client";

import { useEffect, useRef, type ReactNode } from "react";

type StepHeadingProps = {
  readonly children: ReactNode;
  /** True after a step change: focus moves here so a screen reader reads it. */
  readonly takeFocus: boolean;
};

/** The one h1 of a sign in step. */
export function StepHeading({ children, takeFocus }: StepHeadingProps) {
  const ref = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (takeFocus) {
      ref.current?.focus();
    }
  }, [takeFocus]);

  return (
    <h1
      ref={ref}
      tabIndex={-1}
      className="type-title text-balance outline-none md:type-display"
    >
      {children}
    </h1>
  );
}
