"use client";

import { useEffect, useRef, type FormEvent } from "react";
import { formatMoney } from "@/lib/currency";
import { CostRow, CostCard } from "@/components/ui/cost-breakdown-modal";
import { useEditableRow, type ActionResult } from "@/components/ui/editable-row";
import { ItemCommentsButton } from "@/components/items/item-comments";
import { EntityDeleteButton, EntityEditButton } from "@/components/ui/entity-editor";
import { PriceMissing } from "@/components/ui/spec-chips";

type Accessory = {
  id: string;
  name: string;
  sku: string;
  quantity: number;
  soldQuantity: number;
  lowStockThreshold: number;
  /** Left out for roles that can't see cost: hides the purchase price and the cost popup. */
  purchasePrice?: unknown;
  wholesalePrice: unknown;
  retailPrice: unknown;
  connectorType: string | null;
  voltage: string | null;
  fastCharging: boolean;
  notes: string | null;
  expenses?: { category: string; description: string | null; amount: unknown; expenseDate: string | Date }[];
};

type Props = {
  item: Accessory;
  updateAction: (formData: FormData) => Promise<ActionResult>;
  archiveAction: (formData: FormData) => Promise<ActionResult>;
  username?: string;
};

function EditForm({ item, error, pending, onSubmit, cancel }: { item: Accessory; error: string | null; pending: boolean; onSubmit: (event: FormEvent<HTMLFormElement>) => void; cancel: () => void }) {
  return (
    <form onSubmit={onSubmit} className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
      <input type="hidden" name="id" value={item.id} />
      <label className="grid min-w-0 gap-1 text-xs text-slate-600">
        Name
        <input name="name" required defaultValue={item.name} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm" />
      </label>
      <label className="grid min-w-0 gap-1 text-xs text-slate-600">
        SKU
        <input name="sku" required defaultValue={item.sku} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm" />
      </label>
      <label className="grid min-w-0 gap-1 text-xs text-slate-600">
        Low stock threshold
        <input name="lowStockThreshold" type="number" min={0} defaultValue={item.lowStockThreshold} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm" />
      </label>
      {item.purchasePrice !== undefined ? (
        <label className="grid min-w-0 gap-1 text-xs text-slate-600">
          Purchase price
          <input name="purchasePrice" type="number" step="0.01" min={0} defaultValue={Number(item.purchasePrice)} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm" />
        </label>
      ) : null}
      <label className="grid min-w-0 gap-1 text-xs text-slate-600">
        Wholesale price
        <input name="wholesalePrice" type="number" step="0.01" min={0} defaultValue={Number(item.wholesalePrice)} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm" />
      </label>
      <label className="grid min-w-0 gap-1 text-xs text-slate-600">
        Retail price
        <input name="retailPrice" type="number" step="0.01" min={0} defaultValue={Number(item.retailPrice)} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm" />
      </label>
      {error ? <p className="col-span-full text-xs text-red-700">{error}</p> : null}
      <div className="flex items-end gap-2">
        <button type="submit" disabled={pending} className="btn btn-xs btn-primary">
          {pending ? "Saving..." : "Save"}
        </button>
        <button type="button" onClick={cancel} className="btn btn-xs btn-secondary">
          Cancel
        </button>
      </div>
    </form>
  );
}

export function AccessoryTableRow({ item, updateAction, archiveAction, username }: Props) {
  const showCost = item.purchasePrice !== undefined;
  const { editing, error, pending, open, cancel, handleSubmit } = useEditableRow(updateAction);
  const editRowRef = useRef<HTMLTableRowElement>(null);

  // This table lives in a horizontally-scrolling wrapper (more columns than fit on
  // mobile) — the "Edit" button sits in the last column, so on a phone the wrapper is
  // already scrolled right when it's clicked. Without this, the edit form's own fields
  // (leftmost columns) render off-screen and the user has to notice and swipe back.
  useEffect(() => {
    if (editing) editRowRef.current?.scrollIntoView({ inline: "start", block: "nearest" });
  }, [editing]);

  if (editing) {
    return (
      <tr ref={editRowRef} className="border-b border-slate-200 bg-slate-50">
        <td className="px-2 py-2" colSpan={showCost ? 10 : 9}>
          <EditForm item={item} error={error} pending={pending} onSubmit={handleSubmit} cancel={cancel} />
        </td>
      </tr>
    );
  }

  const content = (
    <>
      <td className="px-2 py-2">
        {item.name}
        {item.quantity > 0 ? <PriceMissing retail={item.retailPrice} wholesale={item.wholesalePrice} className="mt-1 flex" /> : null}
      </td>
      <td className="px-2 py-2">{item.sku}</td>
      <td className="px-2 py-2 text-xs text-slate-600">
        {[item.connectorType, item.voltage, item.fastCharging ? "Fast charging" : null].filter(Boolean).join(" · ") || "-"}
      </td>
      <td className="px-2 py-2">{item.quantity}</td>
      <td className="px-2 py-2">{item.soldQuantity}</td>
      <td className="px-2 py-2">{item.lowStockThreshold}</td>
      {showCost ? <td className="px-2 py-2">{formatMoney(Number(item.purchasePrice))}</td> : null}
      <td className="px-2 py-2">{formatMoney(Number(item.wholesalePrice))}</td>
      <td className="px-2 py-2">{formatMoney(Number(item.retailPrice))}</td>
      <td className="px-2 py-2" onClick={(event) => event.stopPropagation()}>
        <div className="flex flex-wrap gap-2">
          <EntityEditButton
            title={`Edit ${item.name}`}
            subtitle={`SKU ${item.sku}`}
            hidden={{ id: item.id }}
            action={updateAction}
            username={username}
            buttonClassName={undefined}
            fields={[
              { name: "name", label: "Name", value: item.name, required: true },
              { name: "sku", label: "SKU", value: item.sku, required: true },
              { name: "lowStockThreshold", label: "Low stock threshold", value: String(item.lowStockThreshold), type: "number" },
              ...(showCost ? [{ name: "purchasePrice", label: "Purchase price", value: String(Number(item.purchasePrice)), type: "number" as const, money: true, sensitive: true }] : []),
              { name: "wholesalePrice", label: "Wholesale price", value: String(Number(item.wholesalePrice)), type: "number", money: true, sensitive: true },
              { name: "retailPrice", label: "Retail price", value: String(Number(item.retailPrice)), type: "number", money: true, sensitive: true },
              { name: "notes", label: "Notes (shown to staff when selling)", value: item.notes ?? "", type: "textarea" },
            ]}
          />
          <ItemCommentsButton entityType="Accessory" entityId={item.id} title={`${item.name} (${item.sku})`} />
          <EntityDeleteButton
            label="Archive"
            confirmLabel="Archive item"
            title={`Archive ${item.name}?`}
            fields={{ id: item.id }}
            action={archiveAction}
            buttonClassName={undefined}
            consequences={[
              item.quantity ? `${item.quantity} unit${item.quantity === 1 ? "" : "s"} in stock leave active stock and can no longer be sold.` : "It has no stock left.",
              item.soldQuantity ? `Its sales history (${item.soldQuantity} sold) is kept.` : "It has no sales history.",
              "It stays in the Recycle Bin for 30 days and can be restored.",
            ]}
          />
        </div>
      </td>
    </>
  );
  if (!showCost) return <tr className="border-b border-slate-200">{content}</tr>;

  return (
    <CostRow
      className="border-b border-slate-200"
      data={{
        name: `${item.name} (${item.sku})`,
        unitCost: Number(item.purchasePrice),
        totalCost: Number(item.purchasePrice),
        wholesalePrice: Number(item.wholesalePrice),
        retailPrice: Number(item.retailPrice),
        details: [
          { label: "Name", value: item.name },
          { label: "SKU", value: item.sku },
          ...(item.connectorType || item.voltage || item.fastCharging
            ? [{ label: "Specs", value: [item.connectorType, item.voltage, item.fastCharging ? "Fast charging" : null].filter(Boolean).join(" · ") }]
            : []),
          { label: "In stock", value: String(item.quantity) },
          { label: "Sold", value: String(item.soldQuantity) },
          { label: "Low stock threshold", value: String(item.lowStockThreshold) },
          ...(item.notes ? [{ label: "Notes", value: item.notes }] : []),
        ],
        expenses: (item.expenses ?? []).map((expense) => ({
          label: expense.category + (expense.description ? ` — ${expense.description}` : ""),
          amount: Number(expense.amount),
          date: new Date(expense.expenseDate).toISOString().slice(0, 10),
        })),
      }}
    >
      {content}
    </CostRow>
  );
}

export function AccessoryGridCard({ item, updateAction, archiveAction, username }: Props) {
  const showCost = item.purchasePrice !== undefined;
  const { editing, error, pending, open, cancel, handleSubmit } = useEditableRow(updateAction);

  if (editing) {
    return <EditForm item={item} error={error} pending={pending} onSubmit={handleSubmit} cancel={cancel} />;
  }

  const content = (
    <>
      <p className="font-semibold text-slate-900">{item.name}</p>
      {item.quantity > 0 ? <PriceMissing retail={item.retailPrice} wholesale={item.wholesalePrice} className="mt-1 flex" /> : null}
      <p className="mt-1 text-sm text-slate-700">{item.sku}</p>
      {item.connectorType || item.fastCharging || item.voltage ? (
        <p className="mt-1 text-xs text-slate-600">
          {[item.connectorType, item.voltage, item.fastCharging ? "Fast charging" : null].filter(Boolean).join(" · ")}
        </p>
      ) : null}
      <p className="mt-3 text-sm text-slate-700">{item.quantity} in stock | {formatMoney(Number(item.retailPrice))}</p>
      {item.notes ? <p className="mt-1 text-xs italic text-slate-500">{item.notes}</p> : null}
      <div className="mt-3 action-row" onClick={(event) => event.stopPropagation()}>
        <EntityEditButton
            title={`Edit ${item.name}`}
            subtitle={`SKU ${item.sku}`}
            hidden={{ id: item.id }}
            action={updateAction}
            username={username}
            buttonClassName={"btn btn-sm btn-secondary"}
            fields={[
              { name: "name", label: "Name", value: item.name, required: true },
              { name: "sku", label: "SKU", value: item.sku, required: true },
              { name: "lowStockThreshold", label: "Low stock threshold", value: String(item.lowStockThreshold), type: "number" },
              ...(showCost ? [{ name: "purchasePrice", label: "Purchase price", value: String(Number(item.purchasePrice)), type: "number" as const, money: true, sensitive: true }] : []),
              { name: "wholesalePrice", label: "Wholesale price", value: String(Number(item.wholesalePrice)), type: "number", money: true, sensitive: true },
              { name: "retailPrice", label: "Retail price", value: String(Number(item.retailPrice)), type: "number", money: true, sensitive: true },
              { name: "notes", label: "Notes (shown to staff when selling)", value: item.notes ?? "", type: "textarea" },
            ]}
          />
          <ItemCommentsButton entityType="Accessory" entityId={item.id} title={`${item.name} (${item.sku})`} />
          <EntityDeleteButton
            label="Archive"
            confirmLabel="Archive item"
            title={`Archive ${item.name}?`}
            fields={{ id: item.id }}
            action={archiveAction}
            buttonClassName={"btn btn-sm btn-danger"}
            consequences={[
              item.quantity ? `${item.quantity} unit${item.quantity === 1 ? "" : "s"} in stock leave active stock and can no longer be sold.` : "It has no stock left.",
              item.soldQuantity ? `Its sales history (${item.soldQuantity} sold) is kept.` : "It has no sales history.",
              "It stays in the Recycle Bin for 30 days and can be restored.",
            ]}
          />
      </div>
    </>
  );
  if (!showCost) return <div>{content}</div>;

  return (
    <CostCard
      data={{
        name: `${item.name} (${item.sku})`,
        unitCost: Number(item.purchasePrice),
        totalCost: Number(item.purchasePrice),
        wholesalePrice: Number(item.wholesalePrice),
        retailPrice: Number(item.retailPrice),
        details: [
          { label: "Name", value: item.name },
          { label: "SKU", value: item.sku },
          ...(item.connectorType || item.voltage || item.fastCharging
            ? [{ label: "Specs", value: [item.connectorType, item.voltage, item.fastCharging ? "Fast charging" : null].filter(Boolean).join(" · ") }]
            : []),
          { label: "In stock", value: String(item.quantity) },
          { label: "Sold", value: String(item.soldQuantity) },
          { label: "Low stock threshold", value: String(item.lowStockThreshold) },
          ...(item.notes ? [{ label: "Notes", value: item.notes }] : []),
        ],
        expenses: (item.expenses ?? []).map((expense) => ({
          label: expense.category + (expense.description ? ` — ${expense.description}` : ""),
          amount: Number(expense.amount),
          date: new Date(expense.expenseDate).toISOString().slice(0, 10),
        })),
      }}
    >
      {content}
    </CostCard>
  );
}
