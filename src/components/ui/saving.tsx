"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { useFormStatus } from "react-dom";
import { TileGrid } from "@/components/ui/tile-loader";
import { beginSaving, isSaving, savingLabel, subscribeSaving, whileSaving } from "@/lib/saving-store";

/**
 * The app-wide "please wait" screen for every create / update / delete. How a save shows it:
 *  - <form action={serverAction}>: put <FormSaving /> inside the form.
 *  - a click or onSubmit handler: use useSavingTransition() instead of useTransition().
 * tests/unit/saving-coverage.test.mjs fails if a new form or handler forgets it.
 */

const GRID = { columns: 3, rows: 3, rowStepMs: 55, colStepMs: 35, durationMs: 420, tileClassName: "size-6 sm:size-7", gapClassName: "gap-2" };
const SLOW_MS = 12_000;
/** Between a form's submit and React reporting it as pending, a second submit is ignored for this long. */
const RESUBMIT_MS = 800;

/** Mounted once, in the root layout. */
export function SavingOverlay() {
  const label = useSyncExternalStore(subscribeSaving, savingLabel, () => null);
  const active = label !== null;
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    setSlow(false);
    if (!active) return;
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS);
    // Reloading or closing mid-save is how "did it save?" duplicates start, so the browser asks first.
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("beforeunload", warn);
    };
  }, [active]);

  useEffect(() => {
    const submittedAt = new WeakMap<HTMLFormElement, number>();
    const stop = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    // Capture phase on window: runs before React sees the event.
    function onSubmit(event: SubmitEvent) {
      const form = event.target as HTMLFormElement;
      if (isSaving()) return stop(event);
      if (!form.querySelector("[data-form-saving]")) return;
      const now = Date.now();
      if (now - (submittedAt.get(form) ?? 0) < RESUBMIT_MS) return stop(event);
      submittedAt.set(form, now);
    }
    // The overlay covers the mouse; this covers the keyboard (Enter, Space, Tab, Esc, typing).
    function onKeyDown(event: KeyboardEvent) {
      if (isSaving() && !event.metaKey && !event.ctrlKey && !event.altKey) stop(event);
    }
    window.addEventListener("submit", onSubmit, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("submit", onSubmit, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  if (!active) return null;
  return (
    <div data-testid="saving-overlay" role="alert" aria-busy="true" className="saving-overlay fixed inset-0 z-[300] flex cursor-wait items-center justify-center bg-white/70 px-4 backdrop-blur-sm dark:bg-slate-950/70 print:hidden">
      <div className="flex flex-col items-center gap-6 text-center">
        <TileGrid {...GRID} />
        <div>
          <p className="text-lg font-semibold text-slate-900">{label}</p>
          <p className="mt-1 text-sm text-slate-600">{slow ? "Still working — please don't reload or submit again." : "Please wait, this only takes a moment."}</p>
        </div>
      </div>
    </div>
  );
}

/** Put inside any <form action={serverAction}>: shows the loading screen until the action is done. */
export function FormSaving({ label }: { label?: string }) {
  const { pending } = useFormStatus();
  useLayoutEffect(() => (pending ? beginSaving(label) : undefined), [pending, label]);
  return <input type="hidden" data-form-saving="" />;
}

/** Drop-in for useTransition() around a save: shows the loading screen and ignores repeat clicks. */
export function useSavingTransition(label?: string): [boolean, (run: () => Promise<void>) => void] {
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);
  const start = useCallback(
    (run: () => Promise<void>) => {
      if (busy.current) return;
      busy.current = true;
      const saving = whileSaving(label, run).finally(() => {
        busy.current = false;
      });
      // startTransition is typed for sync callbacks in React 18 but Next's React awaits async ones.
      startTransition((async () => {
        await saving;
      }) as () => void);
    },
    [label]
  );
  return [pending, start];
}
