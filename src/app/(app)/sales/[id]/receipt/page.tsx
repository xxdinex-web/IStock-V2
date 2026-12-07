import Link from "next/link";
import { notFound } from "next/navigation";
import { getServerSession } from "next-auth";
import { requireUser } from "@/lib/session";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ReceiptActions } from "@/components/sales/receipt-actions";
import { formatMoney } from "@/lib/currency";
import { formatSaleItemName } from "@/lib/format-item-name";
import { companyContactLines, getCompanyLogoUrl, getCompanyProfile } from "@/lib/company";

export default async function ReceiptPage({ params }: { params: { id: string } }) {
  await requireUser();
  const session = await getServerSession(authOptions);
  if (!session) notFound();

  const sale = await prisma.sale.findUnique({
    where: { id: params.id },
    include: { customer: true, invoice: true, items: { include: { phone: { include: { phoneVariant: { include: { phoneModel: true } } } }, accessory: true } } },
  });
  if (!sale) notFound();
  const company = await getCompanyProfile();
  const logoUrl = await getCompanyLogoUrl(company);
  const contactLines = companyContactLines(company);

  return (
    <main className="mx-auto max-w-3xl p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Link href="/sales" className="text-sm text-slate-700 underline">Back to Sales</Link>
        <ReceiptActions saleId={sale.id} fileName={sale.invoice?.invoiceNumber || sale.saleNumber} />
      </div>
      <section className="receipt-paper rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-8">
        <div className="flex items-start justify-between border-b border-slate-200 pb-5">
          <div className="flex items-start gap-3">
            {logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logoUrl} alt="" className="h-12 max-w-[120px] object-contain" />
            ) : null}
            <div>
              <h1 className="text-2xl font-semibold text-slate-950">{company.name || "IStockPro"}</h1>
              {company.tagline ? <p className="text-xs text-slate-500">{company.tagline}</p> : null}
              <p className="text-sm text-slate-600">Sales receipt</p>
              {contactLines.map((line) => (
                <p key={line} className="whitespace-pre-line text-xs text-slate-600">{line}</p>
              ))}
            </div>
          </div>
          <div className="text-right text-sm text-slate-700"><p className="font-semibold text-slate-950">{sale.saleNumber}</p><p>{sale.saleDate.toISOString().slice(0, 10)}</p></div>
        </div>
        <div className="grid gap-2 border-b border-slate-200 py-5 text-sm text-slate-700 sm:grid-cols-2">
          <p><span className="font-semibold text-slate-950">Customer:</span> {sale.customer?.name || "Walk-in customer"}</p>
          <p><span className="font-semibold text-slate-950">Invoice:</span> {sale.invoice?.invoiceNumber || "-"}</p>
        </div>
        <div className="mt-5 overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead><tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500"><th className="py-2">Item</th><th className="py-2">Qty</th><th className="py-2 text-right">Amount</th></tr></thead>
          <tbody>
            {sale.items.map((item) => <tr key={item.id} className="border-b border-slate-200"><td className="py-3">{formatSaleItemName(item)}</td><td className="py-3">{item.quantity}</td><td className="py-3 text-right">{formatMoney(Number(item.lineTotal))}</td></tr>)}
            {!sale.items.length ? <tr><td className="py-3 text-slate-600" colSpan={3}>Summary sale without item lines</td></tr> : null}
          </tbody>
        </table>
        </div>
        <div className="ml-auto mt-6 max-w-xs space-y-2 text-sm text-slate-700">
          <p className="flex justify-between"><span>Subtotal</span><span>{formatMoney(Number(sale.subtotal))}</span></p>
          <p className="flex justify-between"><span>Tax{sale.taxType === "Percent" ? ` (${Number(sale.taxPercent).toFixed(2)}%)` : ""}</span><span>{formatMoney(Number(sale.taxAmount))}</span></p>
          {Number(sale.handlingFee) > 0 ? <p className="flex justify-between"><span>Handling fee</span><span>{formatMoney(Number(sale.handlingFee))}</span></p> : null}
          <p className="flex justify-between"><span>Discount</span><span>-{formatMoney(Number(sale.discount))}</span></p>
          <p className="flex justify-between border-t border-slate-300 pt-2 text-base font-semibold text-slate-950"><span>Total</span><span>{formatMoney(Number(sale.totalAmount))}</span></p>
        </div>
        <p className="mt-8 text-center text-xs text-slate-500">Thank you for your business.</p>
        {company.footerNote ? <p className="mt-1 whitespace-pre-line text-center text-xs text-slate-500">{company.footerNote}</p> : null}
      </section>
    </main>
  );
}
