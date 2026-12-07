/**
 * Which saves are in flight, app-wide. SavingOverlay shows the loading screen while there is at
 * least one. Kept outside React so a second click in the same instant already sees the first save.
 */
type Save = { label: string };

let saves: Save[] = [];
const listeners = new Set<() => void>();

function set(next: Save[]) {
  saves = next;
  listeners.forEach((listener) => listener());
}

/** Starts a save; call the returned function (once or more) when it has finished or failed. */
export function beginSaving(label = "Saving…"): () => void {
  const save = { label };
  set([...saves, save]);
  return () => {
    if (saves.includes(save)) set(saves.filter((entry) => entry !== save));
  };
}

export const isSaving = () => saves.length > 0;
/** Label of the latest save in flight, or null. */
export const savingLabel = (): string | null => saves[saves.length - 1]?.label ?? null;

export function subscribeSaving(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Shows the loading screen while `run` works, and always removes it again. */
export async function whileSaving<T>(label: string | undefined, run: () => Promise<T>): Promise<T> {
  const end = beginSaving(label);
  try {
    return await run();
  } finally {
    end();
  }
}
