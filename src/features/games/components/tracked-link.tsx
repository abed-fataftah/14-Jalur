"use client";

import type { ComponentProps } from "react";
import Link from "next/link";
import { trackEvent, type TrackEventName } from "@/lib/track";

type TrackedLinkProps = ComponentProps<typeof Link> & {
  readonly event: TrackEventName;
};

/** A link that records one event when it is followed. */
export function TrackedLink({ event, onClick, ...props }: TrackedLinkProps) {
  return (
    <Link
      {...props}
      onClick={(clickEvent) => {
        trackEvent(event);
        onClick?.(clickEvent);
      }}
    />
  );
}
