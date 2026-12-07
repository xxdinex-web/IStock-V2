import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { checkReauth } from "@/lib/reauth";

/**
 * Server-side half of the "review sensitive changes" flow (client half:
 * src/components/ui/entity-editor.tsx). Non-sensitive edits apply directly; if any sensitive
 * field actually changed, the request must carry a valid password re-confirm. Every sensitive
 * edit/delete is written to the audit log with its before → after values.
 */

export type GuardResult = { ok: true } | { ok: false; error: string };

const normalize = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object" && "toString" in (value as object)) return String(value).trim();
  if (typeof value === "number") return String(Number(value.toFixed(4)));
  return String(value).trim();
};

const sameValue = (a: unknown, b: unknown) => {
  const left = normalize(a);
  const right = normalize(b);
  if (left === right) return true;
  // Only amounts may differ in writing ("5" = "5.00"). For text that would hide a real change, such as
  // an account number going from 00123 to 123.
  const isNumber = (value: unknown) => typeof value === "number" || (typeof value === "object" && value !== null && "toFixed" in value);
  if (!isNumber(a) && !isNumber(b)) return false;
  const ln = Number(left);
  const rn = Number(right);
  return left !== "" && right !== "" && Number.isFinite(ln) && Number.isFinite(rn) && Math.abs(ln - rn) < 0.005;
};

/** Field-by-field before/after for the keys that actually changed. */
export function diffFields(before: Record<string, unknown>, after: Record<string, unknown>) {
  return Object.keys(after)
    .filter((key) => !sameValue(before[key], after[key]))
    .map((key) => ({ field: key, before: normalize(before[key]), after: normalize(after[key]) }));
}

/** Requires the password re-confirm only when `needed`. */
export async function requireReauthWhen(formData: FormData, needed: boolean): Promise<GuardResult> {
  if (!needed) return { ok: true };
  return checkReauth(formData);
}

/**
 * Writes the audit row. Put it in the same transaction as the change it describes, so neither can be
 * saved without the other: `prisma.$transaction([change, auditChange(…)])`, or pass the transaction as `db`.
 */
export function auditChange(
  action: "SensitiveEdit" | "SensitiveDelete" | "Delete",
  entityType: string,
  entityId: string,
  userId: string | undefined,
  details: Record<string, unknown>,
  db: Prisma.TransactionClient = prisma
) {
  return db.auditLog.create({ data: { action, entityType, entityId, userId: userId || null, details: details as object } });
}
