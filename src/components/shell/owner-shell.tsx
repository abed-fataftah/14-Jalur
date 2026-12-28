import type { ReactNode } from "react";
import type { Viewer } from "@/lib/auth/viewer";
import { AppHeader } from "./app-header";
import type { NavCounts } from "./nav-links";
import { OwnerSidebar } from "./owner-sidebar";
import { SkipLink } from "./skip-link";

type OwnerShellProps = {
  readonly viewer: Viewer;
  readonly children: ReactNode;
  /** Counts on the owner links, such as failed messages (spec 0009). */
  readonly navCounts?: NavCounts;
};

/**
 * The frame around every owner page: the top bar in its owner look, the
 * sidebar from 1024, and the page. Never a bottom tab bar. Under 768 the top
 * bar has a second row for the owner links, so the sticky height is larger.
 */
export function OwnerShell({ viewer, children, navCounts }: OwnerShellProps) {
  return (
    <div className="flex flex-1 flex-col [--shell-bottom:0px] max-md:[--shell-top:97px]">
      <SkipLink />
      <AppHeader viewer={viewer} look="owner" navCounts={navCounts} />
      <div className="flex flex-1">
        <OwnerSidebar counts={navCounts} />
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto flex w-full max-w-(--j-content-max) min-w-0 flex-1 flex-col px-(--j-gutter-phone) pt-5 pb-8 md:px-(--j-gutter-laptop) md:pt-8"
        >
          {children}
        </main>
      </div>
    </div>
  );
}
