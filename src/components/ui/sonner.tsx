"use client";

import type { CSSProperties } from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import {
  CircleCheckIcon,
  InfoIcon,
  LoaderCircleIcon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react";

// The app has one theme, so there is no theme switcher here (no next-themes).
const TOAST_STYLE = {
  "--normal-bg": "var(--j-surface-2)",
  "--normal-text": "var(--j-text)",
  "--normal-border": "var(--j-hairline)",
  "--border-radius": "var(--j-radius-lg)",
  "--width": "min(356px, calc(100vw - 2 * var(--j-gutter-phone)))",
} as CSSProperties;

/** The toast host, styled with the tokens. Always dark, each toast stays 4 s. */
const Toaster = (props: ToasterProps) => {
  return (
    <Sonner
      theme="dark"
      duration={4000}
      className="toaster group"
      icons={{
        success: (
          <CircleCheckIcon aria-hidden="true" className="size-5 text-success" />
        ),
        info: <InfoIcon aria-hidden="true" className="size-5" />,
        warning: (
          <TriangleAlertIcon
            aria-hidden="true"
            className="size-5 text-warning"
          />
        ),
        error: (
          <OctagonXIcon aria-hidden="true" className="size-5 text-danger" />
        ),
        loading: (
          <LoaderCircleIcon
            aria-hidden="true"
            className="size-5 animate-spin"
          />
        ),
      }}
      style={TOAST_STYLE}
      toastOptions={{ classNames: { toast: "type-small" } }}
      {...props}
    />
  );
};

export { Toaster };
