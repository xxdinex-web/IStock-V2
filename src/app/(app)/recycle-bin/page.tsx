import { revalidatePath } from "next/cache";
import { getServerSession } from "next-auth";
import { requireUser } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { authOptions } from "@/lib/auth";
import { canViewCost } from "@/lib/rbac";
import { Card } from "@/components/ui/card";
import { LayoutSwitch } from "@/components/ui/layout-switch";
import { PageHeader } from "@/components/ui/page-header";
import { RestoreButton, RestoreIssueList } from "@/components/ui/restore-button";
import { formatPhoneName } from "@/lib/format-item-name";
import { formatMoney } from "@/lib/currency";
import { SOFT_DELETE_RETENTION_DAYS } from "@/lib/purge";
import { checkRestore, daysLeft, lotRestoreOptions, originalLotNumber, restoreItem, restoreLotSelection, retentionCutoff, type RecycleKind, type RestoreIssue, type RestoreResult } from "@/lib/recycle-bin";
import { ifMoneyTables } from "@/lib/money-transfer-data";
import { formatForeign } from "@/lib/money-transfers";
import { LotRestoreDialog } from "@/components/ui/lot-restore-dialog";

const KINDS: RecycleKind[] = ["lot", "phone", "variant", "model", "customer", "supplier", "accessory", "payment", "lotPayment", "moneySent", "moneyReceived", "moneyGroup", "moneySlip"];

type Row = { kind: RecycleKind; id: string; title: string; detail: string; deletedAt: Date };

const KIND_LABELS: Record<RecycleKind, string> = {
  lot: "Lots",
  phone: "Phone units",
  variant: "Phone variants",
  model: "Phone models",
  customer: "Customers",
  supplier: "Suppliers",
  accessory: "Accessories",
  payment: "Customer payments",
  lotPayment: "Supplier payments",
  moneySent: "Money sent",
  moneyReceived: "Money received",
  moneyGroup: "Money groups",
  moneySlip: "Money slips",
};

export default async function RecycleBinPage({ searchParams }: { searchParams: { type?: string; view?: string } }) {
  await requireUser();
  const session = await getServerSession(authOptions);
  const allowed = canViewCost(session?.user?.role as "admin" | "manager" | "staff" | undefined);
  if (!allowed) {
    return (
      <div>
        <PageHeader title="Recycle Bin" subtitle="Recover recently deleted records" />
        <Card>
          <p className="text-sm text-slate-600">Only admins and managers can view and restore deleted records.</p>
        </Card>
      </div>
    );
  }

  const typeFilter = KINDS.includes(searchParams.type as RecycleKind) ? (searchParams.type as RecycleKind) : null;
  const grid = searchParams.view === "grid";
  const url = (type: string | null, asGrid = grid) => {
    const query = new URLSearchParams({ ...(type ? { type } : {}), ...(asGrid ? { view: "grid" } : {}) }).toString();
    return `/recycle-bin${query ? `?${query}` : ""}`;
  };
  const recent = { deletedAt: { not: null, gte: retentionCutoff() } };

  const [lots, phones, variants, models, customers, suppliers, accessories, payments, lotPayments, moneySent, moneyReceived, moneyGroups, moneySlips] = await Promise.all([
    prisma.lot.findMany({ where: recent, include: { supplier: true, _count: { select: { phones: true } } } }),
    prisma.phone.findMany({ where: recent, include: { lot: true, phoneVariant: { include: { phoneModel: true } } } }),
    prisma.phoneVariant.findMany({ where: recent, include: { phoneModel: true } }),
    prisma.phoneModel.findMany({ where: recent }),
    prisma.customer.findMany({ where: recent }),
    prisma.supplier.findMany({ where: recent }),
    prisma.accessory.findMany({ where: recent }),
    prisma.payment.findMany({ where: recent, include: { invoice: { select: { invoiceNumber: true, sale: { select: { saleNumber: true, customer: { select: { name: true } } } } } } } }),
    prisma.lotPayment.findMany({ where: recent, include: { lot: { select: { lotNumber: true, supplier: { select: { name: true } } } } } }),
    ifMoneyTables(prisma.moneySent.findMany({ where: recent, include: { _count: { select: { slips: true, links: true } } } }), []),
    ifMoneyTables(prisma.moneyReceived.findMany({ where: recent, include: { _count: { select: { slips: true, links: true } } } }), []),
    ifMoneyTables(prisma.moneyGroup.findMany({ where: recent, include: { _count: { select: { sent: true, received: true } } } }), []),
    ifMoneyTables(prisma.moneySlip.findMany({ where: recent, include: { sent: true, received: true } }), []),
  ]);

  // Units deleted in the same action as their (still deleted) lot are restored from the lot's
  // "Restore…" popup, so they're listed under the lot instead of as separate rows.
  const lotDeletedAt = new Map(lots.map((lot) => [lot.id, lot.deletedAt!.getTime()]));
  const withLot = (phone: (typeof phones)[number]) => lotDeletedAt.get(phone.lotId) === phone.deletedAt!.getTime();
  const unitsWithLot = new Map<string, number>();
  for (const phone of phones) if (withLot(phone)) unitsWithLot.set(phone.lotId, (unitsWithLot.get(phone.lotId) ?? 0) + 1);

  const day = (date: Date) => date.toISOString().slice(0, 10);
  const rows: Row[] = [
    ...lots.map((lot) => ({ kind: "lot" as const, id: lot.id, title: `Lot ${originalLotNumber(lot.lotNumber)}`, detail: `${lot.supplier.name} · ${lot._count.phones} unit(s)${unitsWithLot.get(lot.id) ? ` · ${unitsWithLot.get(lot.id)} deleted with it` : ""} · started ${lot.purchaseDate.toISOString().slice(0, 10)}`, deletedAt: lot.deletedAt! })),
    ...phones.filter((phone) => !withLot(phone)).map((phone) => ({ kind: "phone" as const, id: phone.id, title: `IMEI ${phone.imei}`, detail: `${formatPhoneName(phone.phoneVariant)} · lot ${originalLotNumber(phone.lot.lotNumber)} · ${phone.status}`, deletedAt: phone.deletedAt! })),
    ...variants.map((variant) => ({ kind: "variant" as const, id: variant.id, title: formatPhoneName(variant), detail: "Phone variant", deletedAt: variant.deletedAt! })),
    ...models.map((model) => ({ kind: "model" as const, id: model.id, title: `${model.brand} ${model.modelName}`, detail: "Phone model", deletedAt: model.deletedAt! })),
    ...customers.map((customer) => ({ kind: "customer" as const, id: customer.id, title: customer.name, detail: [customer.phone, customer.email].filter(Boolean).join(" · ") || "Customer", deletedAt: customer.deletedAt! })),
    ...suppliers.map((supplier) => ({ kind: "supplier" as const, id: supplier.id, title: supplier.name, detail: [supplier.phone, supplier.email].filter(Boolean).join(" · ") || "Supplier", deletedAt: supplier.deletedAt! })),
    ...accessories.map((item) => ({ kind: "accessory" as const, id: item.id, title: item.name, detail: `${item.category} · SKU ${item.sku}`, deletedAt: item.deletedAt! })),
    ...payments.map((payment) => ({
      kind: "payment" as const,
      id: payment.id,
      title: `${formatMoney(payment.amount)} · ${payment.method}`,
      detail: `Customer payment on sale ${payment.invoice.sale.saleNumber} (${payment.invoice.invoiceNumber})${payment.invoice.sale.customer ? ` · ${payment.invoice.sale.customer.name}` : ""} · paid ${payment.paidAt.toISOString().slice(0, 10)}${payment.reference ? ` · ref ${payment.reference}` : ""}`,
      deletedAt: payment.deletedAt!,
    })),
    ...lotPayments.map((payment) => ({
      kind: "lotPayment" as const,
      id: payment.id,
      title: `${formatMoney(payment.amount)}${payment.method ? ` · ${payment.method}` : ""}`,
      detail: `Supplier payment on lot ${originalLotNumber(payment.lot.lotNumber)} · ${payment.lot.supplier.name} · paid ${payment.paidAt.toISOString().slice(0, 10)}${payment.reference ? ` · ref ${payment.reference}` : ""}`,
      deletedAt: payment.deletedAt!,
    })),
    ...moneySent.map((sent) => ({
      kind: "moneySent" as const,
      id: sent.id,
      title: `${formatMoney(sent.lkrAmount)} sent`,
      detail: [`Sent ${day(sent.sentDate)}`, sent.recipientName, sent.reference && `ref ${sent.reference}`, `${sent._count.links} link(s)`, `${sent._count.slips} slip(s)`].filter(Boolean).join(" · "),
      deletedAt: sent.deletedAt!,
    })),
    ...moneyReceived.map((received) => ({
      kind: "moneyReceived" as const,
      id: received.id,
      title: `${formatForeign(Number(received.foreignAmount), received.currency)} received`,
      detail: [`Received ${day(received.receivedDate)}`, received.payerName, received.reference && `ref ${received.reference}`, `${received._count.links} link(s)`, `${received._count.slips} slip(s)`].filter(Boolean).join(" · "),
      deletedAt: received.deletedAt!,
    })),
    ...moneyGroups.map((group) => ({ kind: "moneyGroup" as const, id: group.id, title: group.name, detail: `${day(group.fromDate)} to ${day(group.toDate)} · ${group._count.sent} sent, ${group._count.received} received`, deletedAt: group.deletedAt! })),
    ...moneySlips.map((slip) => ({
      kind: "moneySlip" as const,
      id: slip.id,
      title: slip.fileName,
      detail: slip.sent ? `Slip of ${formatMoney(slip.sent.lkrAmount)} sent ${day(slip.sent.sentDate)}` : slip.received ? `Slip of ${formatForeign(Number(slip.received.foreignAmount), slip.received.currency)} received ${day(slip.received.receivedDate)}` : "Slip",
      deletedAt: slip.deletedAt!,
    })),
  ].sort((a, b) => b.deletedAt.getTime() - a.deletedAt.getTime());

  // Constraint pre-check, so conflicts show next to each item before anyone clicks Restore.
  const issuesByRow = new Map<string, RestoreIssue[]>(
    await Promise.all(
      rows
        .filter((row) => row.kind === "lot" || row.kind === "phone" || row.kind === "variant" || row.kind === "payment" || row.kind === "lotPayment" || row.kind === "moneySlip")
        .map(async (row) => [`${row.kind}-${row.id}`, await checkRestore(row.kind, row.id)] as const)
    )
  );

  const lotOptions = new Map(await Promise.all(lots.map(async (lot) => [lot.id, await lotRestoreOptions(lot.id)] as const)));

  const counts = KINDS.map((kind) => ({ kind, count: rows.filter((row) => row.kind === kind).length }));
  const visible = typeFilter ? rows.filter((row) => row.kind === typeFilter) : rows;

  async function restore(formData: FormData): Promise<RestoreResult> {
    "use server";
    const actor = await getServerSession(authOptions);
    if (!canViewCost(actor?.user?.role as "admin" | "manager" | "staff" | undefined)) return { ok: false, error: "Not allowed." };
    const kind = String(formData.get("kind") || "") as RecycleKind;
    if (!KINDS.includes(kind)) return { ok: false, error: "Unknown kind of record." };
    const id = String(formData.get("id") || "");
    const result = await restoreItem(kind, id);
    if (result.ok) {
      await prisma.auditLog.create({ data: { action: "Restore", entityType: kind, entityId: id, userId: actor?.user?.id || null, details: {} } });
      for (const path of ["/recycle-bin", "/lots", "/items/phones", "/items/phone-catalog", "/customers", "/suppliers", "/dashboard", "/money-sent", "/sales", "/reports", "/lite"]) revalidatePath(path);
      if (kind === "lotPayment" || kind === "payment") revalidatePath("/", "layout");
    }
    return result;
  }

  async function restoreLot(formData: FormData): Promise<RestoreResult> {
    "use server";
    const actor = await getServerSession(authOptions);
    if (!canViewCost(actor?.user?.role as "admin" | "manager" | "staff" | undefined)) return { ok: false, error: "Not allowed." };
    const lotId = String(formData.get("lotId") || "");
    const unitIds = formData.getAll("unitId").map(String).filter(Boolean);
    const result = await restoreLotSelection(lotId, unitIds);
    if (result.ok) {
      await prisma.auditLog.create({ data: { action: "Restore", entityType: "lot", entityId: lotId, userId: actor?.user?.id || null, details: { unitIds } } });
      for (const path of ["/recycle-bin", "/lots", "/items/phones", "/items/phone-catalog", "/dashboard"]) revalidatePath(path);
    }
    return result;
  }

  return (
    <div>
      <PageHeader
        title="Recycle Bin"
        subtitle={`Deleted records you can still recover — each is permanently removed ${SOFT_DELETE_RETENTION_DAYS} days after deletion`}
        help={
          <p>
            Anything deleted or archived in the last {SOFT_DELETE_RETENTION_DAYS} days is listed here. Restore puts it back exactly as it was. Restoring a lot opens a list of its deleted units so you can bring back all, some or none of them (units
            can&apos;t come back without their lot). Nothing here can be cleared by hand: records leave only when their {SOFT_DELETE_RETENTION_DAYS} days are over. Anything that would break a rule (an IMEI or lot number now used by another record, or a lot/variant/model that is still deleted) is listed under the item in red before you restore — fix it, or restore the parent first.
          </p>
        }
      />

      <div className="mb-4 flex flex-wrap gap-2">
        <a href={url(null)} className={`rounded-full border px-3 py-1 text-sm ${!typeFilter ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 text-slate-700"}`}>
          All ({rows.length})
        </a>
        {counts.map(({ kind, count }) => (
          <a key={kind} href={url(kind)} className={`rounded-full border px-3 py-1 text-sm ${typeFilter === kind ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 text-slate-700"}`}>
            {KIND_LABELS[kind]} ({count})
          </a>
        ))}
      </div>

      <Card>
        <LayoutSwitch list={!grid} listHref={url(typeFilter, false)} gridHref={url(typeFilter, true)} wideOnly={false} />
        <div className="overflow-x-auto">
          <table className={`min-w-full text-sm ${grid ? "table-cards" : ""}`}>
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <th className="px-2 py-2">Type</th>
                <th className="px-2 py-2">Item</th>
                <th className="px-2 py-2">Deleted</th>
                <th className="px-2 py-2">Permanently deleted in</th>
                <th className="px-2 py-2">Action</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const left = daysLeft(row.deletedAt);
                return (
                  <tr key={`${row.kind}-${row.id}`} id={`${row.kind}-${row.id}`} className="scroll-mt-24 border-b border-slate-200 align-top transition-colors target:bg-amber-50 target:ring-2 target:ring-inset target:ring-amber-300">
                    <td data-label="Type" className="whitespace-nowrap px-2 py-2 text-slate-600">{KIND_LABELS[row.kind]}</td>
                    <td data-label="Item" className="px-2 py-2">
                      <p className="font-medium text-slate-900">{row.title}</p>
                      <p className="text-xs text-slate-500">{row.detail}</p>
                      {issuesByRow.get(`${row.kind}-${row.id}`)?.length ? (
                        <div className="mt-1.5 max-w-xl">
                          <RestoreIssueList issues={issuesByRow.get(`${row.kind}-${row.id}`)!} />
                        </div>
                      ) : null}
                    </td>
                    <td data-label="Deleted" className="whitespace-nowrap px-2 py-2">{row.deletedAt.toISOString().slice(0, 16).replace("T", " ")}</td>
                    <td data-label="Removed in" className={`whitespace-nowrap px-2 py-2 ${left <= 3 ? "font-medium text-red-700" : "text-slate-700"}`}>{left} day{left === 1 ? "" : "s"}</td>
                    <td data-label="Action" className="px-2 py-2">
                      {row.kind === "lot" && lotOptions.get(row.id) ? (
                        <LotRestoreDialog lotId={row.id} title={row.title} lotIssues={lotOptions.get(row.id)!.lotIssues} units={lotOptions.get(row.id)!.units} action={restoreLot} />
                      ) : (
                        <RestoreButton kind={row.kind} id={row.id} label={row.title} action={restore} />
                      )}
                    </td>
                  </tr>
                );
              })}
              {!visible.length ? (
                <tr>
                  <td className="px-2 py-5 text-slate-600" colSpan={5}>
                    Nothing deleted in the last {SOFT_DELETE_RETENTION_DAYS} days.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
