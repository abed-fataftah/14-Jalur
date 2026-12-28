import type { ReactNode } from "react";
import type { Viewer } from "@/lib/auth/viewer";
import { AppHeader } from "./app-header";
import { SkipLink } from "./skip-link";
import { TabBar } from "./tab-bar";

type PlayerShellProps = {
  readonly viewer: Viewer;
  readonly children: ReactNode;
  /** The notices bell for a signed in player (spec 0009). */
  readonly bell?: ReactNode;
};

/** The frame around every player page: skip link, top bar, the page, and the bottom tabs under 768. */
export function PlayerShell({ viewer, children, bell }: PlayerShellProps) {
  return (
    <>
      <SkipLink />
      <AppHeader viewer={viewer} look="player" bell={bell} />
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto flex w-full max-w-(--j-content-max) flex-1 flex-col px-(--j-gutter-phone) pt-4 pb-[calc(var(--shell-bottom)+var(--j-space-6))] md:px-(--j-gutter-laptop) md:pt-8"
      >
        {children}
      </main>
      <TabBar />
    </>
  );
}
