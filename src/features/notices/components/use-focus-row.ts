"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Keeps a keyboard or screen reader user's place in a list when the button
 * they pressed goes away (spec 0009, AC-27). Put `rowRef(id)` on each row,
 * then call `focusRow(id)` in the same update that removes the button. Focus
 * moves only when it was really lost, never away from something else.
 */
export function useFocusRow() {
  const rows = useRef(new Map<string, HTMLElement>());
  // A new object each time, so the same row can be asked for twice.
  const [wanted, setWanted] = useState<{ readonly id: string } | undefined>(
    undefined,
  );

  useEffect(() => {
    const lost =
      document.activeElement === null ||
      document.activeElement === document.body;
    if (wanted !== undefined && lost) {
      rows.current.get(wanted.id)?.focus();
    }
  }, [wanted]);

  const rowRef = useCallback(
    (id: string) => (node: HTMLElement | null) => {
      if (node === null) {
        rows.current.delete(id);
      } else {
        rows.current.set(id, node);
      }
    },
    [],
  );
  const focusRow = useCallback((id: string | undefined) => {
    setWanted(id === undefined ? undefined : { id });
  }, []);

  return { rowRef, focusRow };
}
