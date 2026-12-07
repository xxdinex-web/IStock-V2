import { revalidatePath } from "next/cache";
import { PageHeader } from "@/components/ui/page-header";
import { InfoHelp } from "@/components/ui/info-help";
import { Card } from "@/components/ui/card";
import { SIGNED_OUT, currentUser, requireUser } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { canViewCost } from "@/lib/rbac";
import { ListControls } from "@/components/ui/list-controls";
import { Pagination } from "@/components/ui/pagination";
import { parsePage, parsePageSize } from "@/lib/pagination";
import { AccessoryTableRow, AccessoryGridCard } from "@/components/items/accessory-row-editor";
import type { ActionResult } from "@/components/ui/editable-row";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { auditChange, diffFields, requireReauthWhen } from "@/lib/entity-guard";
import { FormSaving } from "@/components/ui/saving";

type SpecField = "connectorType" | "voltage" | "fastCharging";

type Props = {
  title: string;
  category: string;
  route: string;
  specFields?: SpecField[];
  connectorPlaceholder?: string;
  searchParams?: { search?: string; view?: "list" | "grid"; page?: string; pageSize?: string };
};

const DEFAULT_SPEC_FIELDS: SpecField[] = ["connectorType", "voltage", "fastCharging"];

// Prisma's Decimal fields can't be passed to Client Components as-is (React only
// supports plain objects across that boundary) — coerce to numbers at the call site.
function normalizeAccessory(item: {
  id: string;
  name: string;
  sku: string;
  quantity: number;
  soldQuantity: number;
  lowStockThreshold: number;
  purchasePrice: unknown;
  wholesalePrice: unknown;
  retailPrice: unknown;
  connectorType: string | null;
  voltage: string | null;
  fastCharging: boolean;
  notes: string | null;
  expenses: { category: string; description: string | null; amount: unknown; expenseDate: Date }[];
}, showCost: boolean) {
  return {
    ...item,
    purchasePrice: showCost ? Number(item.purchasePrice) : undefined,
    wholesalePrice: Number(item.wholesalePrice),
    retailPrice: Number(item.retailPrice),
  };
}

export async function AccessoryCategoryPage({
  title,
  category,
  route,
  specFields = DEFAULT_SPEC_FIELDS,
  connectorPlaceholder = "Connector type",
  searchParams = {},
}: Props) {
  await requireUser();
  const session = await getServerSession(authOptions);
  const showCost = canViewCost(session?.user?.role);
  const showConnectorType = specFields.includes("connectorType");
  const showVoltage = specFields.includes("voltage");
  const showFastCharging = specFields.includes("fastCharging");
  const search = searchParams.search?.trim() || "";
  const view = searchParams.view === "grid" ? "grid" : "list";
  const page = parsePage(searchParams.page);
  const pageSize = parsePageSize(searchParams.pageSize);
  const where = { category, deletedAt: null, ...(search ? { OR: [{ name: { contains: search, mode: "insensitive" as const } }, { sku: { contains: search, mode: "insensitive" as const } }] } : {}) };
  const [accessoryRows, total] = await prisma.$transaction([
    prisma.accessory.findMany({
    where,
    skip: (page - 1) * pageSize,
    take: pageSize,
    orderBy: { createdAt: "desc" },
  }), prisma.accessory.count({ where })]);

  // Expenses only feed the cost popup, which staff don't get.
  const expenseRows = showCost
    ? await prisma.expense.findMany({ where: { accessoryId: { in: accessoryRows.map((item) => item.id) } }, orderBy: { expenseDate: "desc" } })
    : [];
  const expensesByAccessory = new Map<string, typeof expenseRows>();
  for (const expense of expenseRows) {
    if (!expense.accessoryId) continue;
    const list = expensesByAccessory.get(expense.accessoryId) ?? [];
    list.push(expense);
    expensesByAccessory.set(expense.accessoryId, list);
  }
  const accessories = accessoryRows.map((item) => ({ ...item, expenses: expensesByAccessory.get(item.id) ?? [] }));

  async function createAccessory(formData: FormData) {
    "use server";
    const user = await requireUser();

    const name = String(formData.get("name") || "").trim();
    const sku = String(formData.get("sku") || "").trim();
    const quantity = Number(formData.get("quantity") || 0);
    const lowStockThreshold = Number(formData.get("lowStockThreshold") || 0);
    const purchasePrice = canViewCost(user.role) ? Number(formData.get("purchasePrice") || 0) : 0;
    const wholesalePrice = Number(formData.get("wholesalePrice") || 0);
    const retailPrice = Number(formData.get("retailPrice") || 0);
    const connectorType = String(formData.get("connectorType") || "").trim() || null;
    const fastCharging = formData.get("fastCharging") === "true";
    const voltage = String(formData.get("voltage") || "").trim() || null;
    const notes = String(formData.get("notes") || "").trim() || null;

    if (!name || !sku) {
      return;
    }

    await prisma.accessory.create({
      data: {
        name,
        sku,
        category,
        quantity,
        lowStockThreshold,
        purchasePrice,
        wholesalePrice,
        retailPrice,
        connectorType,
        fastCharging,
        voltage,
        notes,
      },
    });

    revalidatePath(route);
  }

  async function archiveAccessory(formData: FormData): Promise<ActionResult> {
    "use server";
    if (!(await currentUser())) return SIGNED_OUT;
    const id = String(formData.get("id") || "");
    if (!id) return { ok: false, error: "Missing item." };
    const actor = await getServerSession(authOptions);
    const item = await prisma.accessory.findFirst({ where: { id, deletedAt: null }, select: { name: true, sku: true, quantity: true } });
    if (!item) return { ok: false, error: "This item no longer exists." };
    await prisma.$transaction([prisma.accessory.update({ where: { id }, data: { deletedAt: new Date() } }), auditChange("Delete", "Accessory", id, actor?.user?.id, { record: item.name, sku: item.sku, quantity: item.quantity })]);
    revalidatePath(route);
    revalidatePath("/recycle-bin");
    return { ok: true };
  }

  async function updateAccessory(formData: FormData): Promise<ActionResult> {
    "use server";
    const user = await currentUser();
    if (!user) return SIGNED_OUT;
    const id = String(formData.get("id") || "");
    const name = String(formData.get("name") || "").trim();
    const sku = String(formData.get("sku") || "").trim();
    if (!id || !name || !sku) return { ok: false, error: "Name and SKU are required." };
    const current = await prisma.accessory.findUnique({ where: { id } });
    if (!current) return { ok: false, error: "Item not found." };
    const prices = {
      // Staff don't see the purchase price, so their saves must leave it alone.
      purchasePrice: canViewCost(user.role) && formData.has("purchasePrice") ? Number(formData.get("purchasePrice") || 0) : Number(current.purchasePrice),
      wholesalePrice: Number(formData.get("wholesalePrice") || 0),
      retailPrice: Number(formData.get("retailPrice") || 0),
    };
    // Name/SKU/threshold/notes are non-sensitive; price changes need review + password.
    const priceChanges = diffFields({ purchasePrice: current.purchasePrice, wholesalePrice: current.wholesalePrice, retailPrice: current.retailPrice }, prices);
    const guard = await requireReauthWhen(formData, priceChanges.length > 0);
    if (!guard.ok) return guard;
    if (sku !== current.sku && (await prisma.accessory.findUnique({ where: { sku }, select: { id: true } }))) return { ok: false, error: `SKU ${sku} is already used by another item.` };

    const update = prisma.accessory.update({
      where: { id },
      data: {
        name,
        sku,
        lowStockThreshold: Number(formData.get("lowStockThreshold") || 0),
        notes: formData.has("notes") ? String(formData.get("notes") || "").trim() || null : undefined,
        ...prices,
      },
    });
    await prisma.$transaction([update, ...(priceChanges.length ? [auditChange("SensitiveEdit", "Accessory", id, user.id, { changes: priceChanges })] : [])]);

    revalidatePath(route);
    return { ok: true };
  }

  return (
    <div>
      <PageHeader
        title={title}
        subtitle="Accessory inventory with quantity and low-stock tracking"
        help={
          <p>
            Non-serialized stock — tracked by quantity, not individual IMEI. Add new {title.toLowerCase()} here, then use
            search and List/Grid view below to find and edit existing ones. Archiving an item removes it from active
            stock without deleting its sales history.
          </p>
        }
      />

      <Card className="mb-4">
        <h2 className="mb-3 flex items-center gap-1.5 text-lg font-semibold">
          Add {title}
          <InfoHelp size="sm" title={`Add ${title}`}>
            Set the starting quantity and low-stock threshold — you&apos;ll get a low-stock alert on the Dashboard once quantity falls at or below the threshold.
          </InfoHelp>
        </h2>
        <form action={createAccessory} className="grid gap-3 md:grid-cols-3 xl:grid-cols-4">
          <FormSaving />
          <input name="name" placeholder="Name" className="rounded-lg border border-slate-300 bg-white px-3 py-2" required />
          <input name="sku" placeholder="SKU" className="rounded-lg border border-slate-300 bg-white px-3 py-2" required />
          <label className="grid min-w-0 gap-1 text-sm text-slate-700">
            Quantity
            <input name="quantity" type="number" className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2" min={0} defaultValue={0} />
          </label>
          <label className="grid min-w-0 gap-1 text-sm text-slate-700">
            Low stock threshold
            <input name="lowStockThreshold" type="number" className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2" min={0} defaultValue={5} />
          </label>
          {showCost ? (
            <label className="grid min-w-0 gap-1 text-sm text-slate-700">
              Purchase price
              <input name="purchasePrice" type="number" step="0.01" className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2" min={0} defaultValue={0} />
            </label>
          ) : null}
          <label className="grid min-w-0 gap-1 text-sm text-slate-700">
            Wholesale price
            <input name="wholesalePrice" type="number" step="0.01" className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2" min={0} defaultValue={0} />
          </label>
          <label className="grid min-w-0 gap-1 text-sm text-slate-700">
            Retail price
            <input name="retailPrice" type="number" step="0.01" className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2" required min={0} defaultValue={0} />
          </label>
          {showConnectorType ? (
            <input name="connectorType" placeholder={connectorPlaceholder} className="rounded-lg border border-slate-300 bg-white px-3 py-2" />
          ) : null}
          {showVoltage ? (
            <input name="voltage" placeholder="Voltage (e.g. 5V/9V/12V)" className="rounded-lg border border-slate-300 bg-white px-3 py-2" />
          ) : null}
          {showFastCharging ? (
            <label className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700">
              <input name="fastCharging" type="checkbox" value="true" className="size-4" />
              Fast charging
            </label>
          ) : null}
          <input name="notes" placeholder="Notes (shown to staff when selecting this item in a sale)" className="rounded-lg border border-slate-300 bg-white px-3 py-2 md:col-span-2 xl:col-span-3" />
          <button className="btn btn-md btn-primary md:col-span-3 xl:col-span-4">Add</button>
        </form>
      </Card>

      <ListControls search={search} view={view} placeholder="Search by accessory name or SKU" />

      {view === "grid" ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {accessories.map((item) => (
            <Card key={item.id}>
              <AccessoryGridCard item={normalizeAccessory(item, showCost)} updateAction={updateAccessory} archiveAction={archiveAccessory} username={session?.user?.username} />
            </Card>
          ))}
        </div>
      ) : (
      <Card>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <th className="px-2 py-2">Name</th>
                <th className="px-2 py-2">SKU</th>
                <th className="px-2 py-2">Specs</th>
                <th className="px-2 py-2">Quantity</th>
                <th className="px-2 py-2">Sold</th>
                <th className="px-2 py-2">Low Stock Threshold</th>
                {showCost ? <th className="px-2 py-2">Purchase Price</th> : null}
                <th className="px-2 py-2">Wholesale Price</th>
                <th className="px-2 py-2">Retail Price</th>
                  <th className="px-2 py-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {accessories.map((item) => (
                <AccessoryTableRow key={item.id} item={normalizeAccessory(item, showCost)} updateAction={updateAccessory} archiveAction={archiveAccessory} username={session?.user?.username} />
              ))}
              {!accessories.length ? (
                <tr>
                    <td className="px-2 py-5 text-slate-600" colSpan={showCost ? 10 : 9}>
                    No accessories in this category yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>
      )}
      <Pagination page={page} pageSize={pageSize} total={total} query={{ ...(search ? { search } : {}), ...(view ? { view } : {}) }} />
    </div>
  );
}
