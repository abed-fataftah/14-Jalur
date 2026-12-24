"use client";

import { useEffect, useImperativeHandle, useRef, type Ref } from "react";

type TurnstileApi = {
  render: (
    element: HTMLElement,
    options: {
      readonly sitekey: string;
      readonly callback: (token: string) => void;
      readonly "expired-callback": () => void;
      readonly "error-callback": () => void;
      readonly appearance: "interaction-only";
      readonly theme: "dark";
      readonly language: string;
    },
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_ID = "cf-turnstile-script";
const SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** Asks the widget for a fresh token after the last one was used. */
export type TurnstileHandle = { readonly reset: () => void };

type TurnstileProps = {
  readonly siteKey: string;
  readonly language: string;
  /** Called with a token, or undefined when the token ran out or failed. */
  readonly onToken: (token: string | undefined) => void;
  readonly label: string;
  readonly ref?: Ref<TurnstileHandle>;
};

function loadScript(): Promise<TurnstileApi> {
  return new Promise((resolve, reject) => {
    if (window.turnstile !== undefined) {
      resolve(window.turnstile);
      return;
    }
    const existing = document.getElementById(SCRIPT_ID);
    const script =
      existing instanceof HTMLScriptElement
        ? existing
        : Object.assign(document.createElement("script"), {
            id: SCRIPT_ID,
            src: SCRIPT_URL,
            async: true,
            defer: true,
          });
    script.addEventListener("load", () => {
      if (window.turnstile === undefined) {
        reject(new Error("turnstile.missing"));
      } else {
        resolve(window.turnstile);
      }
    });
    script.addEventListener("error", () =>
      reject(new Error("turnstile.load_failed")),
    );
    if (existing === null) {
      document.head.append(script);
    }
  });
}

/**
 * Cloudflare Turnstile in its managed mode: it only shows itself when it
 * needs the person to do something. Each token is good for one code request,
 * so the flow calls reset() after every send and waits for the next token.
 */
export function Turnstile({
  siteKey,
  language,
  onToken,
  label,
  ref,
}: TurnstileProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const widgetRef = useRef<string | undefined>(undefined);
  const onTokenRef = useRef(onToken);

  useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);

  useImperativeHandle(ref, () => ({
    reset: () => {
      onTokenRef.current(undefined);
      if (widgetRef.current !== undefined) {
        window.turnstile?.reset(widgetRef.current);
      }
    },
  }));

  useEffect(() => {
    let cancelled = false;
    loadScript()
      .then((api) => {
        if (cancelled || boxRef.current === null) {
          return;
        }
        widgetRef.current = api.render(boxRef.current, {
          sitekey: siteKey,
          callback: (token) => onTokenRef.current(token),
          "expired-callback": () => onTokenRef.current(undefined),
          "error-callback": () => onTokenRef.current(undefined),
          appearance: "interaction-only",
          theme: "dark",
          language,
        });
      })
      .catch(() => onTokenRef.current(undefined));

    return () => {
      cancelled = true;
      if (widgetRef.current !== undefined) {
        window.turnstile?.remove(widgetRef.current);
        widgetRef.current = undefined;
      }
    };
  }, [siteKey, language]);

  return <div ref={boxRef} aria-label={label} role="group" />;
}
