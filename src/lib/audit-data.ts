import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ifMoneyTables } from "@/lib/money-transfer-data";
import { formatMoney } from "@/lib/currency";
import { formatForeign } from "@/lib/money-transfers";
import { formatPhoneName } from "@/lib/format-item-name";
import { originalLotNumber, retentionCutoff } from "@/lib/recycle-bin";
import { AUDIT_ACTIONS, AUDIT_ENTITIES, AUDIT_FILTERS, auditEntity, auditEntityTypes, describeAudit, idsIn } from "@/lib/audit-view";

export type AuditFilter = { action?: string; entity?: string; userId?: string };

/** Today's names of the records, so the page shows "Lot 12" and not an id. Purged ones have none. */
async function recordNames(ids: string[]): Promise<Map<string, string>> {
  const where = { id: { in: ids } };
  const name = { where, select: { id: true, name: true } };
  const [lots, phones, variants, models, customers, suppliers, accessories, sales, users, sent, received, groups] = await Promise.all([
    prisma.lot.findMany({ where, select: { id: true, lotNumber: true } }),
    prisma.phone.findMany({ where, select: { id: true, imei: true } }),
    prisma.phoneVariant.findMany({ where, include: { phoneModel: true } }),
    prisma.phoneModel.findMany({ where, select: { id: true, brand: true, modelName: true } }),
    prisma.customer.findMany(name),
    prisma.supplier.findMany(name),
    prisma.accessory.findMany(name),
    prisma.sale.findMany({ where, select: { id: true, saleNumber: true } }),
    prisma.user.findMany({ where, select: { id: true, username: true } }),
    ifMoneyTables(prisma.moneySent.findMany({ where, select: { id: true, lkrAmount: true } }), []),
    ifMoneyTables(prisma.moneyReceived.findMany({ where, select: { id: true, currency: true, foreignAmount: true } }), []),
    ifMoneyTables(prisma.moneyGroup.findMany(name), []),
  ]);
  return new Map<string, string>([
    ...lots.map((row) => [row.id, `Lot ${originalLotNumber(row.lotNumber)}`] as const),
    ...phones.map((row) => [row.id, `IMEI ${row.imei}`] as const),
    ...variants.map((row) => [row.id, formatPhoneName(row)] as const),
    ...models.map((row) => [row.id, `${row.brand} ${row.modelName}`] as const),
    ...[...customers, ...suppliers, ...accessories, ...groups].map((row) => [row.id, row.name] as const),
    ...sales.map((row) => [row.id, `Sale ${row.saleNumber}`] as const),
    ...users.map((row) => [row.id, row.username] as const),
    ...received.map((row) => [row.id, formatForeign(Number(row.foreignAmount), row.currency)] as const),
    ...sent.map((row) => [row.id, formatMoney(Number(row.lkrAmount))] as const),
  ]);
}

/** One page of the audit trail. The caller checks the role: the details include costs. */
export async function loadAudit(filter: AuditFilter, page: number, pageSize: number) {
  const actions = AUDIT_FILTERS[filter.action as keyof typeof AUDIT_FILTERS] ?? Object.keys(AUDIT_ACTIONS);
  const where: Prisma.AuditLogWhereInput = {
    action: { in: [...actions] },
    createdAt: { gte: retentionCutoff() },
    ...(filter.entity && AUDIT_ENTITIES[filter.entity] ? { entityType: { in: auditEntityTypes(filter.entity) } } : {}),
    ...(filter.userId ? { userId: filter.userId } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize, include: { user: { select: { name: true, username: true } } } }),
  ]);
  const names = await recordNames(Array.from(new Set(rows.flatMap((row) => [row.entityId, ...idsIn(row.details)]))));
  return {
    total,
    rows: rows.map((row) => {
      const { record, changes, facts } = describeAudit(row.action, row.details, names);
      const entity = auditEntity(row.entityType);
      return {
        id: row.id,
        at: row.createdAt,
        action: AUDIT_ACTIONS[row.action as keyof typeof AUDIT_ACTIONS],
        entity: AUDIT_ENTITIES[entity] ?? entity,
        record: record || (names.get(row.entityId) ?? ""),
        who: row.user ? row.user.name || row.user.username : "Unknown",
        changes,
        facts,
      };
    }),
  };
}
