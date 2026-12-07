import { revalidatePath } from "next/cache";
import Link from "next/link";
import { getServerSession } from "next-auth";
import { requireUser } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { authOptions } from "@/lib/auth";
import { canViewCost } from "@/lib/rbac";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { ListControls } from "@/components/ui/list-controls";
import { Pagination } from "@/components/ui/pagination";
import { parsePage, parsePageSize } from "@/lib/pagination";
import { QuotationForm } from "@/components/quotations/quotation-form";
import { formatMoney } from "@/lib/currency";
import { formatPhoneName } from "@/lib/format-item-name";
import { QuotationRowActions } from "@/components/quotations/quotation-row-actions";
import { EntityLink } from "@/components/ui/entity-link";
import { withErrorLog } from "@/lib/error-log";
import { FormSaving } from "@/components/ui/saving";

type CartLine = { key: string; unitPrice: number; quantity: number };

export default async function QuotationsPage({ searchParams }: { searchParams: { search?: string; filter?: string; filter3?: string; view?: "list" | "grid"; page?: string; pageSize?: string } }) {
  await requireUser();
  const session = await getServerSession(authOptions);
  const showCost = canViewCost(session?.user?.role as "admin" | "manager" | "staff" | undefined);
  const search = searchParams.search?.trim() || "";
  const status = searchParams.filter || "";
  const quoteType = searchParams.filter3 || "";
  const page = parsePage(searchParams.page);
  const pageSize = parsePageSize(searchParams.pageSize);
  const view = searchParams.view === "grid" ? "grid" : "list";
  const [customers, models, variants, stockPhones] = await Promise.all([
    prisma.customer.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" } }),
    prisma.phoneModel.findMany({ where: { deletedAt: null }, orderBy: [{ brand: "asc" }, { modelName: "asc" }] }),
    prisma.phoneVariant.findMany({ where: { deletedAt: null, phoneModel: { deletedAt: null } }, include: { phoneModel: true }, orderBy: { variantName: "asc" } }),
    prisma.phone.findMany({ where: { deletedAt: null, status: "InStock" }, select: { phoneVariantId: true, retailPrice: true, wholesalePrice: true, purchasePrice: true, tagCost: true, batteryCost: true, repairCost: true }, orderBy: { createdAt: "desc" } }),
  ]);

  // Quotation lines are model/variant level (no specific unit), so offer the most recent in-stock
  // unit's retail/wholesale price as the starting price — still editable per line.
  const priceByVariant = new Map<string, { retail: number; wholesale: number; inStock: number; cost: { unitCost: number; totalCost: number; breakdown: { label: string; amount: number }[] } }>();
  for (const phone of stockPhones) {
    const existing = priceByVariant.get(phone.phoneVariantId);
    if (existing) {
      existing.inStock += 1;
      continue;
    }
    const retail = Number(phone.retailPrice ?? 0);
    const wholesale = Number(phone.wholesalePrice ?? 0) || retail;
    const unitCost = Number(phone.purchasePrice);
    const extras = [
      { label: "Tag cost", amount: Number(phone.tagCost) },
      { label: "Battery cost", amount: Number(phone.batteryCost) },
      { label: "Repair cost", amount: Number(phone.repairCost) },
    ];
    priceByVariant.set(phone.phoneVariantId, { retail, wholesale, inStock: 1, cost: { unitCost, totalCost: unitCost + extras.reduce((sum, entry) => sum + entry.amount, 0), breakdown: extras } });
  }
  const quoteWhere = {
    ...(status ? { status } : {}),
    ...(quoteType ? { saleType: quoteType as "Retail" | "Wholesale" } : {}),
    ...(search ? { OR: [{ quoteNumber: { contains: search, mode: "insensitive" as const } }, { customer: { name: { contains: search, mode: "insensitive" as const } } }] } : {}),
  };
  const quotations = await prisma.quotation.findMany({
    skip: (page - 1) * pageSize,
    take: pageSize,
    where: quoteWhere,
    orderBy: { quoteDate: "desc" },
    include: { customer: true, items: true, convertedSale: true },
  });
  const total = await prisma.quotation.count({ where: quoteWhere });

  async function createQuotation(formData: FormData) {
    "use server";
    await requireUser();
    return withErrorLog("quotations: createQuotation", formData, async () => {
      const customerId = String(formData.get("customerId") || "").trim() || null;
      const customerEmail = String(formData.get("customerEmail") || "").trim() || null;
      const customerPhone = String(formData.get("customerPhone") || "").trim() || null;
      const saleTypeInput = String(formData.get("saleType") || "Retail");
      const saleType = (saleTypeInput === "Wholesale" ? "Wholesale" : "Retail") as "Retail" | "Wholesale";
      const taxTypeInput = String(formData.get("taxType") || "Percent");
      const taxType = (taxTypeInput === "Amount" ? "Amount" : "Percent") as "Percent" | "Amount";
      const taxValue = Number(formData.get("taxValue") || 0);
      const handlingFee = Number(formData.get("handlingFee") || 0);
      const validDays = Number(formData.get("validDays") || 7);
      const notes = String(formData.get("notes") || "").trim() || null;

      let cartLines: CartLine[] = [];
      try {
        cartLines = JSON.parse(String(formData.get("cartItems") || "[]"));
      } catch {
        cartLines = [];
      }

      // An empty cart must not produce a phantom $0 quotation with no line items.
      if (!cartLines.length) return;

      const subtotal = cartLines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
      const taxPercent = taxType === "Percent" ? taxValue : subtotal > 0 ? (taxValue / subtotal) * 100 : 0;
      const taxAmount = taxType === "Percent" ? (subtotal * taxValue) / 100 : taxValue;
      const totalAmount = subtotal + taxAmount + handlingFee;

      await prisma.quotation.create({
        data: {
          quoteNumber: `QTN-${Date.now()}`,
          customerId,
          customerEmail,
          customerPhone,
          saleType,
          subtotal,
          taxType,
          taxPercent,
          taxAmount,
          handlingFee,
          totalAmount,
          notes,
          validUntil: new Date(Date.now() + validDays * 86400000),
          status: "Draft",
          items: {
            create: cartLines.map((line) => {
              const [itemType, itemId] = line.key.split(":");
              return {
                description: itemType === "variant" ? "Phone variant" : "Phone model",
                phoneModelId: itemType === "model" ? itemId : null,
                phoneVariantId: itemType === "variant" ? itemId : null,
                quantity: line.quantity,
                unitPrice: line.unitPrice,
                lineTotal: line.unitPrice * line.quantity,
              };
            }),
          },
        },
      });

      revalidatePath("/quotations");
    });
  }

  async function convertQuotationToSale(formData: FormData) {
    "use server";
    const seller = await requireUser();
    return withErrorLog("quotations: convertQuotationToSale", formData, async () => {
      const quotationId = String(formData.get("quotationId") || "");
      const quotation = await prisma.quotation.findUnique({ where: { id: quotationId } });
      if (!quotation) return;

      const now = Date.now();
      const sale = await prisma.sale.create({
        data: {
          saleNumber: `SAL-${now}`,
          customerId: quotation.customerId,
          saleType: quotation.saleType,
          subtotal: quotation.subtotal,
          taxType: quotation.taxType,
          taxPercent: quotation.taxPercent,
          taxAmount: quotation.taxAmount,
          handlingFee: quotation.handlingFee,
          discount: 0,
          totalAmount: quotation.totalAmount,
          createdById: seller.id,
        },
      });

      await prisma.invoice.create({
        data: {
          invoiceNumber: `INV-${now}`,
          saleId: sale.id,
          totalAmount: quotation.totalAmount,
          status: "Unpaid",
        },
      });

      await prisma.quotation.update({
        where: { id: quotation.id },
        data: { status: "Converted", convertedSaleId: sale.id },
      });

      revalidatePath("/quotations");
      revalidatePath("/sales");
    });
  }

  async function createCustomerDependency(formData: FormData) {
    "use server";
    await requireUser();
    const name = String(formData.get("name") || "").trim();
    if (!name) return;
    await prisma.customer.create({ data: { name, phone: String(formData.get("phone") || "").trim() || null, email: String(formData.get("email") || "").trim() || null } });
    revalidatePath("/quotations");
  }

  return (
    <div>
      <PageHeader
        title="Quotations"
        subtitle="Create, price, and convert quotations into sales"
        help={
          <p>
            Draft a price quote for a customer before committing to a sale. A quotation doesn&apos;t reserve stock or
            affect inventory — once the customer accepts, click Convert on it to turn it into an actual sale with an
            invoice.
          </p>
        }
      />
      <Card className="mb-4">
        <QuotationForm
          customers={customers.map((customer) => ({ value: customer.id, label: customer.name }))}
          customerQuickAdd={{ label: "Customer", action: createCustomerDependency, fields: [{ name: "name", label: "Name", required: true }, { name: "phone", label: "Phone" }, { name: "email", label: "Email" }] }}
          items={[
            ...models.map((model) => {
              const modelVariants = variants.filter((variant) => variant.phoneModelId === model.id);
              const priced = modelVariants.map((variant) => priceByVariant.get(variant.id)).find(Boolean);
              const inStock = modelVariants.reduce((sum, variant) => sum + (priceByVariant.get(variant.id)?.inStock ?? 0), 0);
              return {
                value: `model:${model.id}`,
                label: `${model.brand} ${model.modelName}`,
                price: priced?.retail ?? 0,
                wholesalePrice: priced?.wholesale ?? 0,
                ...(showCost && priced ? { cost: priced.cost } : {}),
                category: "Model",
                details: [
                  { label: "Brand", value: model.brand },
                  { label: "Model", value: model.modelName },
                  { label: "Variants", value: String(modelVariants.length) },
                  { label: "In stock", value: String(inStock) },
                  { label: "Warranty", value: `${model.warrantyMonths} months` },
                ],
              };
            }),
            ...variants.map((variant) => {
              const priced = priceByVariant.get(variant.id);
              const specs = [["Color", variant.color], ["Storage", variant.storage], ["RAM", variant.ram], ["Screen", variant.screenSize], ["Processor", variant.processor], ["Camera", variant.camera], ["OS", variant.os], ["Network", variant.networkType], ["Battery", variant.battery]]
                .filter(([, value]) => value)
                .map(([label, value]) => ({ label: label as string, value: value as string }));
              return {
                value: `variant:${variant.id}`,
                label: formatPhoneName(variant),
                price: priced?.retail ?? 0,
                wholesalePrice: priced?.wholesale ?? 0,
                ...(showCost && priced ? { cost: priced.cost } : {}),
                category: "Variant",
                details: [
                  { label: "Model", value: `${variant.phoneModel.brand} ${variant.phoneModel.modelName}` },
                  { label: "Variant", value: variant.variantName },
                  ...specs,
                  { label: "In stock", value: String(priced?.inStock ?? 0) },
                ],
              };
            }),
          ]}
          action={createQuotation}
        />
      </Card>

      <ListControls search={search} filter={status} view={view} filterLabel="All statuses" filterOptions={["Draft", "Sent", "Accepted", "Rejected", "Converted"].map((value) => ({ label: value, value }))} filter3={quoteType} filter3Label="Retail & Wholesale" filterOptions3={["Retail", "Wholesale"].map((value) => ({ label: value, value }))} placeholder="Search quote number or customer" />

      {view === "grid" ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {quotations.map((q) =><Card key={q.id}><p className="font-semibold text-slate-900">{q.quoteNumber}</p><p className="mt-1 text-sm text-slate-700">{q.customer ? <EntityLink kind="customer" id={q.customer.id}>{q.customer.name}</EntityLink> : "Walk-in"}</p><p className="text-sm text-slate-700">Valid until {q.validUntil ? q.validUntil.toISOString().slice(0, 10) : "-"}</p><p className="mt-3 text-lg font-semibold text-slate-900">{formatMoney(Number(q.totalAmount))}</p><p className="text-sm text-slate-700">{q.status}</p><span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-medium ${q.saleType === "Wholesale" ? "bg-purple-100 text-purple-800" : "bg-slate-100 text-slate-700"}`}>{q.saleType}</span><div className="mt-3 flex flex-wrap gap-2"><Link href={`/quotations/${q.id}`} className="btn btn-sm btn-secondary">View</Link><a href={`/api/quotations/${q.id}/pdf`} download className="btn btn-sm btn-secondary">PDF</a><QuotationRowActions large={true} canDeleteConverted={showCost} username={session?.user?.username} quotation={{ id: q.id, quoteNumber: q.quoteNumber, status: q.status, validUntil: q.validUntil, customerPhone: q.customerPhone, customerEmail: q.customerEmail, notes: q.notes, totalAmount: q.totalAmount, itemCount: q.items.length, convertedSaleNumber: q.convertedSale?.saleNumber ?? null }} />{q.status !== "Converted" ? <form action={convertQuotationToSale}><FormSaving /><input type="hidden" name="quotationId" value={q.id} /><button className="btn btn-sm btn-primary">Convert</button></form> : q.convertedSale ? <Link href={`/sales/${q.convertedSale.id}`} className="btn btn-sm btn-secondary">View Sale {q.convertedSale.saleNumber}</Link> : null}</div></Card>)}
        </div>
      ) : (
      <Card>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <th className="px-2 py-2">Quote #</th>
                <th className="px-2 py-2">Customer</th>
                <th className="px-2 py-2">Type</th>
                <th className="px-2 py-2">Valid Until</th>
                <th className="px-2 py-2">Total</th>
                <th className="px-2 py-2">Status</th>
                <th className="px-2 py-2">Action</th>
                <th className="px-2 py-2">View</th>
              </tr>
            </thead>
            <tbody>
              {quotations.map((q) => (
                <tr key={q.id} className="border-b border-slate-200">
                  <td className="px-2 py-2">{q.quoteNumber}</td>
                  <td className="px-2 py-2">{q.customer ? <EntityLink kind="customer" id={q.customer.id}>{q.customer.name}</EntityLink> : "Walk-in"}</td>
                  <td className="px-2 py-2"><span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${q.saleType === "Wholesale" ? "bg-purple-100 text-purple-800" : "bg-slate-100 text-slate-700"}`}>{q.saleType}</span></td>
                  <td className="px-2 py-2">{q.validUntil ? q.validUntil.toISOString().slice(0, 10) : "-"}</td>
                  <td className="px-2 py-2">{formatMoney(Number(q.totalAmount))}</td>
                  <td className="px-2 py-2">{q.status}</td>
                  <td className="px-2 py-2">
                    {q.status !== "Converted" ? (
                      <form action={convertQuotationToSale}>
                        <FormSaving />
                        <input type="hidden" name="quotationId" value={q.id} />
                        <button className="btn btn-xs btn-primary">Convert</button>
                      </form>
                    ) : q.convertedSale ? (
                      <Link href={`/sales/${q.convertedSale.id}`} className="text-slate-800 underline">
                        Sale {q.convertedSale.saleNumber}
                      </Link>
                    ) : (
                      "Converted"
                    )}
                  </td>
                  <td className="px-2 py-2"><span className="flex flex-wrap items-center gap-2"><Link href={`/quotations/${q.id}`} className="text-slate-800 underline">View</Link><a href={`/api/quotations/${q.id}/pdf`} download className="text-slate-800 underline">PDF</a><QuotationRowActions large={false} canDeleteConverted={showCost} username={session?.user?.username} quotation={{ id: q.id, quoteNumber: q.quoteNumber, status: q.status, validUntil: q.validUntil, customerPhone: q.customerPhone, customerEmail: q.customerEmail, notes: q.notes, totalAmount: q.totalAmount, itemCount: q.items.length, convertedSaleNumber: q.convertedSale?.saleNumber ?? null }} /></span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      )}
      <Pagination page={page} pageSize={pageSize} total={total} query={{ ...(search ? { search } : {}), ...(status ? { filter: status } : {}), ...(quoteType ? { filter3: quoteType } : {}), view }} />
    </div>
  );
}
