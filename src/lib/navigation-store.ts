/**
 * Whether the app is on its way to another page, so something shows the moment a link is clicked
 * instead of when the server answers. RouteProgress detects link clicks and search/filter forms by
 * itself; code that calls router.push() calls startNavigation(url) first.
 */
export type Navigating = "page" | "same-page" | null;

let state: Navigating = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
/** If a navigation never completes (dropped connection), give the current page back. */
const GIVE_UP_MS = 20_000;

function set(next: Navigating) {
  if (timer) clearTimeout(timer);
  timer = next ? setTimeout(() => set(null), GIVE_UP_MS) : null;
  if (state === next) return;
  state = next;
  listeners.forEach((listener) => listener());
}

/** What going from one URL to another needs: a new page, the same page reloaded, or nothing. */
export function navigationKind(current: string, target: string): Navigating {
  const from = new URL(current);
  let to: URL;
  try {
    to = new URL(target, current);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(to.protocol) || to.origin !== from.origin || to.pathname.startsWith("/api/")) return null;
  if (to.pathname !== from.pathname) return "page";
  return to.searchParams.toString() !== from.searchParams.toString() ? "same-page" : null;
}

export function startNavigation(url: string) {
  const kind = navigationKind(window.location.href, url);
  if (kind) set(kind);
}
/** A search/filter form the browser submits itself: always a full load, even with equal filters. */
export const startFormNavigation = () => set("same-page");
export const finishNavigation = () => set(null);
export const navigating = () => state;
export function subscribeNavigation(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
