"use client";

import { useState } from "react";

type CountChangeProps = {
  /** The text to show, for example "11" or "Full". */
  readonly value: string;
};

/**
 * Shows a value that drops in when it changes after the first paint (the
 * spots left number, pages/game.md). The first value just shows.
 */
export function CountChange({ value }: CountChangeProps) {
  const [first] = useState(value);
  return value === first ? (
    <>{value}</>
  ) : (
    <span key={value} className="count-in">
      {value}
    </span>
  );
}
