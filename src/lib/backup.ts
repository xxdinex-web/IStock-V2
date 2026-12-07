import { prisma } from "@/lib/prisma";
import { ifMoneyTables } from "@/lib/money-transfer-data";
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
  "moneyGroup",
  "moneySent",
  "moneyReceived",
  "moneyLink",
  "moneySlip",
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
    const rows = delegate.findMany({ orderBy: { createdAt: "asc" } }).catch(() =>
      delegate.findMany({}),
    );
    data[entity] = entity.startsWith("money") ? await ifMoneyTables(rows, []) : await rows;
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
  for (const row of backup.data.moneySlip ?? []) add(row.fileUrl);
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

// "Natural keys": real-world unique identifiers distinct from the database id (IMEI, SKU, lot
// number…). Used as a second duplicate check beyond id, so restoring into a database that already
// has the same business record (created separately, with a different id) doesn't duplicate it.
// activeOnly: the key is only unique among non-deleted rows (IMEIs of deleted phones can repeat),
// so a live record is matched against live rows, and a deleted one against every row.
const NATURAL_KEYS: Partial<Record<EntityName, { fields: string[]; activeOnly?: boolean }>> = {
  phoneModel: { fields: ["brand", "modelName"] },
  phoneVariant: { fields: ["phoneModelId", "variantName"] },
  lot: { fields: ["lotNumber"] },
  phone: { fields: ["imei"], activeOnly: true },
  accessory: { fields: ["sku"] },
  sale: { fields: ["saleNumber"] },
  invoice: { fields: ["invoiceNumber"] },
  return: { fields: ["returnNumber"] },
  returnInvoice: { fields: ["creditNoteNumber"] },
  quotation: { fields: ["quoteNumber"] },
};

const LOOKUP_CHUNK = 1000;
const CREATE_CHUNK = 200;

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

type Delegate = {
  findMany: (args: unknown) => Promise<Record<string, unknown>[]>;
  create: (args: unknown) => Promise<unknown>;
  createMany: (args: unknown) => Promise<{ count: number }>;
};

/** Ids (from `ids`) that already exist in the table — one query per 1000 ids. */
async function existingIds(delegate: Delegate, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (const part of chunks(ids, LOOKUP_CHUNK)) {
    for (const row of await delegate.findMany({ where: { id: { in: part } }, select: { id: true } })) found.add(String(row.id));
  }
  return found;
}

/**
 * Adds rows in batches. createMany(skipDuplicates) = INSERT … ON CONFLICT DO NOTHING, so a row
 * that clashes with any unique rule is skipped, never duplicated. If a batch fails (e.g. a row
 * points at something missing), its rows are retried one by one so only the bad ones fail.
 */
async function createInBatches(delegate: Delegate, rows: Record<string, unknown>[]) {
  let created = 0;
  let skipped = 0;
  let errors = 0;
  for (const part of chunks(rows, CREATE_CHUNK)) {
    try {
      const result = await delegate.createMany({ data: part, skipDuplicates: true });
      created += result.count;
      skipped += part.length - result.count;
    } catch {
      for (const row of part) {
        try {
          await delegate.create({ data: row });
          created++;
        } catch {
          errors++;
        }
      }
    }
  }
  return { created, skipped, errors };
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
  // A few at a time, so many images don't run past the time limit.
  for (const part of chunks(imageEntries, 6)) {
    await Promise.all(
      part.map(async (entry) => {
        try {
          if (await fileExists(entry.key)) {
            skipped++;
            return;
          }
          await uploadFile(entry.data, entry.key, contentTypeFor(entry.key));
          created++;
        } catch {
          errors++;
        }
      })
    );
  }
  result.summary.push({ entity: "files", created, skipped, errors });
  return result;
}

function contentTypeFor(key: string) {
  const extension = key.toLowerCase().split(".").pop() ?? "";
  return ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", pdf: "application/pdf" } as Record<string, string>)[extension] ?? "application/octet-stream";
}

/**
 * Backups made before money sent and received were separate records: each transfer becomes one of
 * each, linked, under the same ids the database migration gave them (so nothing is added twice).
 */
export function splitOldTransfers(data: Record<string, Record<string, unknown>[]>) {
  const transfers = data.moneyTransfer;
  if (!Array.isArray(transfers) || data.moneySent) return;
  data.moneySent = transfers.map(({ currency: _currency, foreignAmount: _amount, ...sent }) => sent);
  data.moneyReceived = transfers.map((row) => ({ id: row.id, submissionKey: row.submissionKey, receivedDate: row.sentDate, currency: row.currency, foreignAmount: row.foreignAmount, createdById: row.createdById, deletedAt: row.deletedAt, createdAt: row.createdAt, updatedAt: row.updatedAt }));
  data.moneyLink = transfers.map((row) => ({ id: row.id, sentId: row.id, receivedId: row.id, createdAt: row.createdAt }));
  data.moneySlip = (data.moneyTransferSlip ?? []).map(({ moneyTransferId, ...slip }) => ({ ...slip, sentId: moneyTransferId }));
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

  splitOldTransfers(parsed.data);
  const summary: ImportSummary = [];
  // Each table is checked with a couple of queries (not one per record) so a big backup finishes
  // well inside the server's time limit. Only missing rows are added; nothing is changed.
  const userIds = new Set((await prisma.user.findMany({ select: { id: true } })).map((user) => user.id));

  for (const entity of ENTITY_ORDER) {
    const records = parsed.data[entity];
    if (!Array.isArray(records) || !records.length) {
      summary.push({ entity, created: 0, skipped: 0, errors: 0 });
      continue;
    }
    const delegate = (prisma as unknown as Record<string, Delegate>)[entity];
    let skipped = 0;
    let errors = 0;
    try {
      const byId = await existingIds(delegate, records.map((record) => record.id).filter((id): id is string => typeof id === "string"));

      // Natural keys already in the database (e.g. a phone with this IMEI under another id).
      const natural = NATURAL_KEYS[entity];
      const keyOf = (row: Record<string, unknown>) => natural!.fields.map((field) => String(row[field] ?? "")).join("\u0000");
      const takenKeys = new Set<string>(); // every row
      const liveKeys = new Set<string>(); // rows that aren't deleted
      if (natural) {
        const [first] = natural.fields;
        const values = Array.from(new Set(records.map((record) => record[first]).filter((value) => value !== null && value !== undefined && value !== "")));
        const select = Object.fromEntries([...natural.fields, ...(natural.activeOnly ? ["deletedAt"] : [])].map((field) => [field, true]));
        for (const part of chunks(values, LOOKUP_CHUNK)) {
          for (const row of await delegate.findMany({ where: { [first]: { in: part } }, select })) {
            takenKeys.add(keyOf(row));
            if (!row.deletedAt) liveKeys.add(keyOf(row));
          }
        }
      }

      const toCreate: Record<string, unknown>[] = [];
      for (const rawRecord of records) {
        if (typeof rawRecord.id === "string" && byId.has(rawRecord.id)) {
          skipped++;
          continue;
        }
        if (natural && (natural.activeOnly && !rawRecord.deletedAt ? liveKeys : takenKeys).has(keyOf(rawRecord))) {
          skipped++;
          continue;
        }
        const record = { ...rawRecord };
        // Keep who made the sale when that user exists here; otherwise credit the admin importing.
        if (entity === "sale" && !(typeof record.createdById === "string" && userIds.has(record.createdById))) record.createdById = currentUserId;
        toCreate.push(record);
      }
      const result = await createInBatches(delegate, toCreate);
      summary.push({ entity, created: result.created, skipped: skipped + result.skipped, errors: errors + result.errors });
    } catch {
      errors = records.length - skipped;
      summary.push({ entity, created: 0, skipped, errors });
    }
  }

  // Company details, item comments and price history (kept in the activity log).
  if (Array.isArray(parsed.auditRecords) && parsed.auditRecords.length) {
    const rows = parsed.auditRecords.filter((raw) => BUSINESS_AUDIT_ACTIONS.includes(String(raw.action)));
    const delegate = prisma.auditLog as unknown as Delegate;
    let skipped = 0;
    try {
      const byId = await existingIds(delegate, rows.map((raw) => raw.id).filter((id): id is string => typeof id === "string"));
      const toCreate = rows
        .filter((raw) => {
          const exists = typeof raw.id === "string" && byId.has(raw.id);
          if (exists) skipped++;
          return !exists;
        })
        .map((raw) => ({
          id: raw.id ? String(raw.id) : undefined,
          action: String(raw.action),
          entityType: String(raw.entityType ?? ""),
          entityId: String(raw.entityId ?? ""),
          userId: typeof raw.userId === "string" && userIds.has(raw.userId) ? raw.userId : null,
          details: (raw.details ?? {}) as object,
          createdAt: raw.createdAt ? new Date(String(raw.createdAt)) : undefined,
        }));
      const result = await createInBatches(delegate, toCreate);
      summary.push({ entity: "businessRecords", created: result.created, skipped: skipped + result.skipped, errors: result.errors });
    } catch {
      summary.push({ entity: "businessRecords", created: 0, skipped, errors: rows.length - skipped });
    }
  }

  return { summary, invalid: false };
}
