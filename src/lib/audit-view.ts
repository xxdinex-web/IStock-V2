// What the Audit page shows, and which rows are removed after 30 days. Pure (no database, no imports).
//
// The AuditLog table holds more than the audit trail: company details, item comments, price history,
// the error log, failed logins and password changes. So both lists below name what is allowed; a new
// kind of row stays hidden, and stays stored, until it is added here on purpose.

/** Changed, deleted or restored records. Never passwords, logins or errors. */
export const AUDIT_ACTIONS = {
  SensitiveEdit: "Edited",
  SensitiveDelete: "Deleted",
  Delete: "Deleted",
  Restore: "Restored",
  PhonePriceChange: "Edited",
} as const;

/** Price changes are left out: the Price History page needs all of them. */
export const PURGED_AUDIT_ACTIONS = ["SensitiveEdit", "SensitiveDelete", "Delete", "Restore", "ReauthFailure"] as const;

/** The page's filter, and the actions behind each choice. */
export const AUDIT_FILTERS = { edited: ["SensitiveEdit", "PhonePriceChange"], deleted: ["SensitiveDelete", "Delete"], restored: ["Restore"] } as const;

export const AUDIT_ENTITIES: Record<string, string> = {
  MoneySent: "Money sent",
  MoneyReceived: "Money received",
  MoneyGroup: "Money group",
  MoneySlip: "Money slip",
  MoneyTransfer: "Money transfer",
  MoneyTransferSlip: "Money slip",
  Sale: "Sale",
  Payment: "Customer payment",
  Return: "Return",
  Quotation: "Quotation",
  Lot: "Lot",
  LotPayment: "Supplier payment",
  Phone: "Phone unit",
  PhoneVariant: "Phone variant",
  PhoneModel: "Phone model",
  Accessory: "Accessory",
  Customer: "Customer",
  Supplier: "Supplier",
  Expense: "Expense",
  TaxPayment: "Tax payment",
  User: "User",
};

// The Recycle Bin writes its own names ("lot", "variant"…).
const RECYCLE_ENTITIES: Record<string, string> = { variant: "PhoneVariant", model: "PhoneModel" };
/** One name per kind of record, whichever way the row was written. */
export const auditEntity = (entityType: string) => RECYCLE_ENTITIES[entityType] ?? entityType.charAt(0).toUpperCase() + entityType.slice(1);
/** Every spelling stored for that kind, for the filter. */
export const auditEntityTypes = (entity: string) => [entity, entity.charAt(0).toLowerCase() + entity.slice(1), ...Object.keys(RECYCLE_ENTITIES).filter((key) => RECYCLE_ENTITIES[key] === entity)];

const SECRET = /pass|hash|token|secret|credential|cookie|session|fileurl|logokey|submissionkey/i;
const LABELS: Record<string, string> = { lkrAmount: "LKR sent", foreignAmount: "Amount received", imei: "IMEI", sku: "SKU", isActive: "Can log in", fromDate: "First day", toDate: "Last day", phoneVariantId: "Variant" };

export function fieldLabel(field: string): string {
  if (LABELS[field]) return LABELS[field];
  const words = field.replace(/Id$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type AuditChange = { field: string; before: string; after: string };
export type AuditFact = { field: string; value: string };
type Names = ReadonlyMap<string, string>;

function show(value: unknown, names: Names): string {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map((entry) => show(entry, names)).filter(Boolean).join("; ");
  if (typeof value === "object") {
    return Object.entries(value)
      .filter(([key]) => !SECRET.test(key))
      .map(([key, entry]) => [fieldLabel(key), show(entry, names)])
      .filter(([, text]) => text)
      .map(([label, text]) => `${label}: ${text}`)
      .join(", ");
  }
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}T00:00:00/.test(text)) return text.slice(0, 10);
  return names.get(text) ?? (text === "true" ? "Yes" : text === "false" ? "No" : text);
}

/** Turns stored details into "from → to" rows plus other facts. `names` replaces record ids. */
export function describeAudit(action: string, details: unknown, names: Names = new Map()): { record: string; changes: AuditChange[]; facts: AuditFact[] } {
  const data = details && typeof details === "object" && !Array.isArray(details) ? (details as Record<string, unknown>) : {};
  const change = (field: unknown, before: unknown, after: unknown): AuditChange[] => (SECRET.test(String(field)) ? [] : [{ field: fieldLabel(String(field)), before: show(before, names), after: show(after, names) }]);
  if (action === "PhonePriceChange") return { record: "", changes: change(data.field, data.oldPrice, data.newPrice), facts: [] };
  // A unit moved to another lot used to be written as { field, from, to }.
  if (typeof data.field === "string" && "from" in data && "to" in data) return { record: show(data.imei, names), changes: change(data.field, data.from, data.to), facts: [] };
  const changes = Array.isArray(data.changes) ? data.changes.flatMap((entry) => (entry && typeof entry === "object" ? change((entry as AuditChange).field, (entry as AuditChange).before, (entry as AuditChange).after) : [])) : [];
  const facts = Object.entries(data)
    .filter(([key]) => key !== "changes" && key !== "record" && !SECRET.test(key))
    .map(([key, value]) => ({ field: fieldLabel(key), value: show(value, names) }))
    .filter((fact) => fact.value);
  return { record: show(data.record, names), changes, facts };
}

/** Record ids mentioned anywhere in the details, to look their names up. */
export function idsIn(value: unknown): string[] {
  if (typeof value === "string") return /^c[a-z0-9]{20,30}$/.test(value) ? [value] : [];
  if (value && typeof value === "object") return Object.values(value).flatMap(idsIn);
  return [];
}
