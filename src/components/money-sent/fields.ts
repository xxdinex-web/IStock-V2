export const LABEL = "grid min-w-0 content-start gap-1 text-sm text-slate-700";
export const INPUT = "w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2";
export const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
