"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import { finishNavigation, navigating, startFormNavigation, startNavigation, subscribeNavigation } from "@/lib/navigation-store";

/** Detects navigations on the click itself (see navigation-store) and draws the bar at the top. */
export function RouteProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const key = `${pathname}?${searchParams.toString()}`;
  const active = useSyncExternalStore(subscribeNavigation, navigating, () => null) !== null;
  const [progress, setProgress] = useState(15);

  useEffect(() => finishNavigation(), [key]);

  useEffect(() => {
    setProgress(15);
    if (!active) return;
    const timer = setInterval(() => setProgress((current) => (current < 85 ? current + Math.random() * 8 : current)), 200);
    return () => clearInterval(timer);
  }, [active]);

  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a");
      const href = anchor?.getAttribute("href");
      if (!anchor || !href) return;
      if (href.startsWith("/api/")) {
        // Downloads leave the page as it is; the file can take a few seconds to be built.
        toast("Preparing your download…", { icon: "⏳", id: "download" });
        return;
      }
      if (anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      startNavigation(href);
    }
    // Bubble phase on window: by now React has cancelled every form it handles itself, so what's
    // left is a search/filter form the browser is about to load.
    function onSubmit(event: SubmitEvent) {
      if (!event.defaultPrevented) startFormNavigation();
    }
    // Coming back with the browser's Back button can restore the page exactly as it was left.
    const onPageShow = (event: PageTransitionEvent) => event.persisted && finishNavigation();
    // Capture phase: run before Next.js Link's own handler calls preventDefault().
    document.addEventListener("click", onClick, true);
    window.addEventListener("submit", onSubmit);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("submit", onSubmit);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  if (!active) return null;

  return (
    <div className="pointer-events-none fixed left-0 top-0 z-[100] h-1 w-full">
      <div className="h-full bg-blue-500 shadow-[0_0_8px_rgba(59,130,246,0.7)] transition-[width] duration-200 ease-out" style={{ width: `${progress}%` }} />
    </div>
  );
}
