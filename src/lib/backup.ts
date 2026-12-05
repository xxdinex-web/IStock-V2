import { prisma } from "@/lib/prisma";
import { downloadFile, fileExists, isStorageKey, uploadFile } from "@/lib/storage";
import { isZip, readZip, writeZip } from "@/lib/zip";

// Entities in dependency order — parents must be created before children that
// reference them by foreign key. User/AuditLog are intentionally excluded:
// User holds credentials (passwordHash) which must never leave the system via
// backup, and AuditLog is system-generated, not business data to restore.
const ENTITY_ORDER = [
  "phoneModel",
  "phoneVariant",
  "supplier",
  "customer",
  "lot",
  "lotPayment",
  "phone",
  "accessory",
  "lotAccessoryItem",
  "sale",
  "saleItem",
  "invoice",
  "payment",
  "return",
  "returnItem",
  "returnInvoice",
  "quotation",
  "quotationItem",
  "expense",
  "taxPayment",
  "taxPaymentReceipt",
] as const;

export type EntityName = (typeof ENTITY_ORDER)[number];

/** v2: adds lot accessory batches, business records kept in the activity log, and images (zip). */
export const BACKUP_VERSION = 2;

/**
 * Activity-log rows that are really business data (the app stores them there): company
 * details, seller-side item comments and the price-change history. The rest of the audit log
 * (logins, error log, change trail) is system history and stays out of backups.
 */
const BUSINESS_AUDIT_ACTIONS = ["CompanyProfile", "ItemComment", "PhonePriceChange"];

export type BackupFile = {
  version: number;
  exportedAt: string;
  data: Record<EntityName, Record<string, unknown>[]>;
  auditRecords?: Record<string, unknown>[];
  /** Storage keys of the images/files included in the zip (and any that couldn't be read). */
  files?: { included: string[]; missing: string[] };
};

// Decimal fields serialize as Decimal.js instances; JSON.stringify needs a
// replacer to turn them into plain strings (Prisma accepts numeric strings
// back on create, so no special parsing is needed on import).
function decimalSafeReplacer(_key: string, value: unknown) {
  if (value && typeof value === "object" && typeof (value as { toFixed?: unknown }).toFixed === "function") {
    return (value as { toString(): string }).toString();
  }
  return value;
}

async function collectBackup(): Promise<BackupFile> {
  const data = {} as Record<EntityName, Record<string, unknown>[]>;
  for (const entity of ENTITY_ORDER) {
    // Every archived (soft-deleted) record is included as-is — a backup must
    // faithfully capture state, including archives, without resurrecting them.
    const delegate = (prisma as unknown as Record<string, { findMany: (args: unknown) => Promise<Record<string, unknown>[]> }>)[entity];
    data[entity] = await delegate.findMany({ orderBy: { createdAt: "asc" } }).catch(() =>
      delegate.findMany({}),
    );
  }
  const auditRecords = (await prisma.auditLog.findMany({ where: { action: { in: BUSINESS_AUDIT_ACTIONS } }, orderBy: { createdAt: "asc" } })) as unknown as Record<string, unknown>[];
  return { version: BACKUP_VERSION, exportedAt: new Date().toISOString(), data, auditRecords };
}

/** JSON-only backup (records, no images). */
export async function exportBackup(): Promise<string> {
  return JSON.stringify(await collectBackup(), decimalSafeReplacer, 2);
}

/** Every stored file (payment slips, receipts, logo…) the records point to. */
function fileKeys(backup: BackupFile): string[] {
  const keys = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && value.trim() && isStorageKey(value)) keys.add(value);
  };
  for (const row of backup.data.lotPayment ?? []) add(row.proofImageUrl);
  for (const row of backup.data.payment ?? []) add(row.proofImageUrl);
  for (const row of backup.data.expense ?? []) add(row.receiptUrl);
  for (const row of backup.data.taxPaymentReceipt ?? []) add(row.fileUrl);
  for (const row of backup.data.invoice ?? []) add(row.pdfUrl);
  for (const row of backup.data.returnInvoice ?? []) add(row.pdfUrl);
  for (const row of backup.auditRecords ?? []) {
    if (row.action === "CompanyProfile") add((row.details as { logoKey?: unknown } | null)?.logoKey);
  }
  return Array.from(keys);
}

const FILE_PREFIX = "files/";

/**
 * Full backup as a ZIP: backup.json (all records) plus every image/file under files/<storage key>.
 * Files are fetched a few at a time; ones that can't be read are listed in backup.json → files.missing.
 */
export async function exportBackupArchive(): Promise<{ zip: Buffer; fileCount: number; missing: string[] }> {
  const backup = await collectBackup();
  const keys = fileKeys(backup);
  const entries: { name: string; data: Buffer }[] = [];
  const included: string[] = [];
  const missing: string[] = [];
  for (let index = 0; index < keys.length; index += 6) {
    const batch = keys.slice(index, index + 6);
    const results = await Promise.all(batch.map((key) => downloadFile(key).catch(() => null)));
    results.forEach((file, position) => {
      const key = batch[position];
      if (file) {
        entries.push({ name: FILE_PREFIX + key, data: file.data });
        included.push(key);
      } else missing.push(key);
    });
  }
  backup.files = { included, missing };
  const json = Buffer.from(JSON.stringify(backup, decimalSafeReplacer, 2), "utf8");
  const readme = Buffer.from(
    [
      "IStockPro backup",
      `Exported: ${backup.exportedAt}`,
      "",
      "backup.json  - every business record (inventory, lots, sales, payments, quotations, expenses, company details, comments, price history).",
      "files/       - payment slips, receipts and the company logo, stored under the same names the records point to.",
      "",
      "Restore: Settings > Database Backup > Import, and choose this .zip file. Import only adds what's missing; it never overwrites.",
      missing.length ? `\nNot included (couldn't be read from storage): ${missing.length} file(s) - see backup.json > files.missing.` : "",
    ].join("\n"),
    "utf8"
  );
  return { zip: writeZip([{ name: "backup.json", data: json }, { name: "README.txt", data: readme }, ...entries]), fileCount: included.length, missing };
}

// Extracts a "natural key" where clause for entities that have a real-world
// unique identifier distinct from their database id (IMEI, SKU, lot number,
// etc.) — used as a second duplicate check beyond id, so restoring into a
// database that already has the same business record (created independently,
// with a different id) still doesn't produce a duplicate.
function naturalKeyWhere(entity: EntityName, record: Record<string, unknown>): Record<string, unknown> | null {
  switch (entity) {
    case "phoneModel":
      return { brand_modelName: { brand: record.brand, modelName: record.modelName } };
    case "phoneVariant":
      return { phoneModelId_variantName: { phoneModelId: record.phoneModelId, variantName: record.variantName } };
    case "lot":
      return { lotNumber: record.lotNumber };
    case "phone":
      return { imei: record.imei };
    case "accessory":
      return { sku: record.sku };
    case "sale":
      return { saleNumber: record.saleNumber };
    case "invoice":
      return { invoiceNumber: record.invoiceNumber };
    case "return":
      return { returnNumber: record.returnNumber };
    case "returnInvoice":
      return { creditNoteNumber: record.creditNoteNumber };
    case "quotation":
      return { quoteNumber: record.quoteNumber };
    default:
      return null;
  }
}

export type ImportSummary = {
  entity: EntityName | "businessRecords" | "files";
  created: number;
  skipped: number;
  errors: number;
}[];

/**
 * Imports a backup: either a .zip from exportBackupArchive (records + images) or a plain .json.
 * Records are only ever added (matched by id and natural keys); images are put back in storage
 * only where nothing is stored under that name yet.
 */
export async function importBackupArchive(file: Buffer, currentUserId: string): Promise<{ summary: ImportSummary; invalid: boolean }> {
  if (!isZip(file)) return importBackup(file.toString("utf8"), currentUserId);
  let files: Map<string, Buffer>;
  try {
    files = readZip(file);
  } catch {
    return { summary: [], invalid: true };
  }
  const json = files.get("backup.json") ?? Array.from(files.entries()).find(([name]) => name.endsWith("/backup.json"))?.[1];
  if (!json) return { summary: [], invalid: true };
  const result = await importBackup(json.toString("utf8"), currentUserId);
  if (result.invalid) return result;

  // Re-upload images. The zip may have an extra top folder if it was re-zipped by hand.
  let created = 0;
  let skipped = 0;
  let errors = 0;
  const imageEntries = Array.from(files.entries())
    .map(([name, data]) => {
      const at = name.indexOf(FILE_PREFIX);
      return at >= 0 ? { key: name.slice(at + FILE_PREFIX.length), data } : null;
    })
    .filter((entry): entry is { key: string; data: Buffer } => Boolean(entry && entry.key));
  for (const entry of imageEntries) {
    try {
      if (await fileExists(entry.key)) {
        skipped++;
        continue;
      }
      await uploadFile(entry.data, entry.key, contentTypeFor(entry.key));
      created++;
    } catch {
      errors++;
    }
  }
  result.summary.push({ entity: "files", created, skipped, errors });
  return result;
}

function contentTypeFor(key: string) {
  const extension = key.toLowerCase().split(".").pop() ?? "";
  return ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", pdf: "application/pdf" } as Record<string, string>)[extension] ?? "application/octet-stream";
}

export async function importBackup(fileText: string, currentUserId: string): Promise<{ summary: ImportSummary; invalid: boolean }> {
  let parsed: BackupFile;
  try {
    parsed = JSON.parse(fileText);
  } catch {
    return { summary: [], invalid: true };
  }
  if (!parsed || typeof parsed !== "object" || !parsed.data || typeof parsed.version !== "number") {
    return { summary: [], invalid: true };
  }

  const summary: ImportSummary = [];

  for (const entity of ENTITY_ORDER) {
    const records = parsed.data[entity];
    if (!Array.isArray(records) || !records.length) {
      summary.push({ entity, created: 0, skipped: 0, errors: 0 });
      continue;
    }

    const delegate = (prisma as unknown as Record<
      string,
      { findUnique: (args: unknown) => Promise<unknown>; findFirst: (args: unknown) => Promise<unknown>; create: (args: unknown) => Promise<unknown> }
    >)[entity];

    let created = 0;
    let skipped = 0;
    let errors = 0;

    for (const rawRecord of records) {
      const record = { ...rawRecord };
      // Sale.createdById points at a User, which is never exported/imported —
      // re-link every restored sale to whichever admin is running the import.
      if (entity === "sale" && "createdById" in record) {
        record.createdById = currentUserId;
      }

      try {
        const existingById = record.id ? await delegate.findUnique({ where: { id: record.id } }) : null;
        if (existingById) {
          skipped++;
          continue;
        }
        const naturalWhere = naturalKeyWhere(entity, record);
        if (naturalWhere) {
          const existingByKey = await delegate.findFirst({ where: naturalWhere });
          if (existingByKey) {
            skipped++;
            continue;
          }
        }
        await delegate.create({ data: record });
        created++;
      } catch {
        errors++;
      }
    }

    summary.push({ entity, created, skipped, errors });
  }

  // Company details, item comments and price history (kept in the activity log).
  if (Array.isArray(parsed.auditRecords) && parsed.auditRecords.length) {
    let created = 0;
    let skipped = 0;
    let errors = 0;
    const userIds = new Set((await prisma.user.findMany({ select: { id: true } })).map((user) => user.id));
    for (const raw of parsed.auditRecords) {
      if (!BUSINESS_AUDIT_ACTIONS.includes(String(raw.action))) continue;
      try {
        if (raw.id && (await prisma.auditLog.findUnique({ where: { id: String(raw.id) } }))) {
          skipped++;
          continue;
        }
        await prisma.auditLog.create({
          data: {
            id: raw.id ? String(raw.id) : undefined,
            action: String(raw.action),
            entityType: String(raw.entityType ?? ""),
            entityId: String(raw.entityId ?? ""),
            userId: typeof raw.userId === "string" && userIds.has(raw.userId) ? raw.userId : null,
            details: (raw.details ?? {}) as object,
            createdAt: raw.createdAt ? new Date(String(raw.createdAt)) : undefined,
          },
        });
        created++;
      } catch {
        errors++;
      }
    }
    summary.push({ entity: "businessRecords", created, skipped, errors });
  }

  return { summary, invalid: false };
}
