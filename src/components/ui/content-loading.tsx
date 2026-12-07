"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { navigating, subscribeNavigation } from "@/lib/navigation-store";

/**
 * Wraps the page content. Clicking through to another page swaps it for a skeleton at once; a
 * filter, tab or page number on the same page dims it in place, so the scroll position is kept.
 */
export function ContentLoading({ children }: { children: ReactNode }) {
  const state = useSyncExternalStore(subscribeNavigation, navigating, () => null);
  return (
    <>
      {state === "page" ? <PageSkeleton /> : null}
      {state === "same-page" ? (
        <div data-testid="content-loading" role="status" className="pointer-events-none fixed inset-x-0 top-20 z-40 flex justify-center print:hidden">
          <span className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-800 shadow-lg">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </span>
        </div>
      ) : null}
      {/* Hidden, not unmounted: if the navigation fails, whatever was typed is still there. */}
      <div hidden={state === "page"} aria-busy={state !== null} className={state === "same-page" ? "pointer-events-none animate-pulse opacity-50" : undefined}>
        {children}
      </div>
    </>
  );
}
