import { getServerSession } from "next-auth";
import { requireUser } from "@/lib/session";
import { authOptions } from "@/lib/auth";
import { canViewCost } from "@/lib/rbac";
import { PageHeader } from "@/components/ui/page-header";
import { InfoHelp } from "@/components/ui/info-help";
import { Card } from "@/components/ui/card";
import { computeReportData } from "@/lib/reports";
import { formatMoney } from "@/lib/currency";
import { RevenueTrendChart } from "@/components/reports/revenue-trend-chart";
import { SalesByItemChart } from "@/components/reports/sales-by-item-chart";
import { InventoryValuationChart } from "@/components/reports/inventory-valuation-chart";
import Link from "next/link";
import { computeReportExtras } from "@/lib/report-extras";
import { PeriodComparison, ReportBreakdowns } from "@/components/reports/report-breakdowns";

const AGING_DAYS = 60;

function toDateInputValue(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseRange(searchParams?: { from?: string; to?: string }) {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const from = searchParams?.from ? new Date(`${searchParams.from}T00:00:00`) : monthStart;
  const to = searchParams?.to ? new Date(`${searchParams.to}T23:59:59.999`) : now;
  return { from, to };
}

export default async function ReportsPage({ searchParams }: { searchParams?: { from?: string; to?: string } }) {
  await requireUser();
  const session = await getServerSession(authOptions);
  const allowed = canViewCost(session?.user?.role as "admin" | "manager" | "staff" | undefined);

  if (!allowed) {
    return (
      <div>
        <PageHeader title="Reports" subtitle="Finance reports are restricted to manager and admin roles" />
        <Card>
          <p className="text-sm text-slate-700">You do not have permission to access P&L and cost analysis reports.</p>
        </Card>
      </div>
    );
  }

  const { from, to } = parseRange(searchParams);
  const [data, extras] = await Promise.all([computeReportData(from, to), computeReportExtras(from, to)]);
  const now = new Date();
  const presets = [
    { label: "Today", from: now, to: now },
    { label: "Last 7 days", from: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6), to: now },
    { label: "This month", from: new Date(now.getFullYear(), now.getMonth(), 1), to: now },
    { label: "Last month", from: new Date(now.getFullYear(), now.getMonth() - 1, 1), to: new Date(now.getFullYear(), now.getMonth(), 0) },
    { label: "Last 3 months", from: new Date(now.getFullYear(), now.getMonth() - 2, 1), to: now },
    { label: "This year", from: new Date(now.getFullYear(), 0, 1), to: now },
  ].map((preset) => ({ label: preset.label, from: toDateInputValue(preset.from), to: toDateInputValue(preset.to) }));
  const fromValue = toDateInputValue(from);
  const toValue = toDateInputValue(to);
  const { financial: f, inventory: inv, salesByItem, dailyRevenue } = data;
  const exportQuery = new URLSearchParams({ from: toDateInputValue(from), to: toDateInputValue(to) }).toString();

  return (
    <div>
      <PageHeader
        title="Reports"
        subtitle="Financial performance and inventory management analysis"
        help={
          <p>
            Everything on this page except the two Receivables/Payables and Inventory Valuation sections is scoped to
            the From/To date range you pick below — those two are always as-of-right-now snapshots. Use Download Report
            to export the current range.
          </p>
        }
      />

      <Card className="mb-4">
        <form method="get" className="flex flex-wrap items-end gap-3">
          <label className="grid min-w-0 gap-1 text-xs text-slate-600">
            From
            <input type="date" name="from" defaultValue={toDateInputValue(from)} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-slate-600">
            To
            <input type="date" name="to" defaultValue={toDateInputValue(to)} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
          </label>
          <button type="submit" className="btn btn-md btn-primary">Apply Range</button>
          <a href={`/api/reports/export?${exportQuery}`} className="btn btn-md btn-secondary">Download Report</a>
        </form>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {presets.map((preset) => (
            <Link key={preset.label} href={`/reports?from=${preset.from}&to=${preset.to}`} className={`btn btn-sm ${preset.from === fromValue && preset.to === toValue ? "btn-primary" : "btn-secondary"}`}>
              {preset.label}
            </Link>
          ))}
        </div>
      </Card>

      <nav className="mb-4 flex flex-wrap gap-1.5 text-xs print:hidden" aria-label="Report sections">
        {[
          { href: "#overview", label: "Overview" },
          { href: "#trend", label: "Trend & P&L" },
          { href: "#breakdowns", label: "Sales breakdowns" },
          { href: "#balances", label: "Receivables & payables" },
          { href: "#inventory", label: "Inventory" },
        ].map((link) => (
          <a key={link.href} href={link.href} className="rounded-full border border-slate-200 bg-white px-3 py-1 text-slate-700 hover:bg-slate-50">
            {link.label}
          </a>
        ))}
      </nav>

      <PeriodComparison comparison={extras.comparison} showCost />

      <h2 id="overview" className="mb-2 mt-2 flex scroll-mt-6 items-center gap-1.5 text-sm font-semibold uppercase tracking-wide text-slate-500">
        Financial Overview ({toDateInputValue(from)} to {toDateInputValue(to)})
        <InfoHelp size="sm" title="Financial Overview">
          Key totals for the selected date range: revenue, cost of goods sold, gross/net profit, expenses, taxes, and refunds. Net Profit is revenue minus COGS, returns, operating expenses, and taxes.
        </InfoHelp>
      </h2>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <p className="text-sm font-medium text-slate-700">Revenue</p>
          <p className="mt-2 text-3xl font-semibold">{formatMoney(f.revenue)}</p>
          <p className="mt-1 text-xs text-slate-600">{f.completedSaleCount} completed sales · avg {formatMoney(f.avgSaleValue)}</p>
        </Card>
        <Card>
          <p className="text-sm font-medium text-slate-700">Quotation Totals</p>
          <p className="mt-2 text-3xl font-semibold">{formatMoney(f.quotationTotals)}</p>
          <p className="mt-1 text-xs text-slate-600">{f.quotationCount} quotations issued</p>
        </Card>
        <Card>
          <p className="text-sm font-medium text-slate-700">Cost of Goods Sold</p>
          <p className="mt-2 text-3xl font-semibold">{formatMoney(f.cogs)}</p>
          <p className="mt-1 text-xs text-slate-600">Phones {formatMoney(f.phoneCogs)} · Accessories {formatMoney(f.accessoryCogs)}</p>
        </Card>
        <Card>
          <p className="text-sm font-medium text-slate-700">Gross Profit</p>
          <p className="mt-2 text-3xl font-semibold">{formatMoney(f.grossProfit)}</p>
          <p className="mt-1 text-xs text-slate-600">{f.grossMargin.toFixed(1)}% margin</p>
        </Card>
        <Card>
          <p className="text-sm font-medium text-slate-700">Net Profit</p>
          <p className="mt-2 text-3xl font-semibold">{formatMoney(f.netProfit)}</p>
          <p className="mt-1 text-xs text-slate-600">{f.netMargin.toFixed(1)}% margin, after expenses/tax/refunds</p>
        </Card>
        <Card>
          <p className="text-sm font-medium text-slate-700">Operating Expenses</p>
          <p className="mt-2 text-2xl font-semibold">{formatMoney(f.expenses)}</p>
        </Card>
        <Card>
          <p className="text-sm font-medium text-slate-700">Taxes Paid</p>
          <p className="mt-2 text-2xl font-semibold">{formatMoney(f.taxes)}</p>
        </Card>
        <Card>
          <p className="text-sm font-medium text-slate-700">Refunds Issued</p>
          <p className="mt-2 text-2xl font-semibold">{formatMoney(f.refunds)}</p>
          <p className="mt-1 text-xs text-slate-600">{f.returnCountInPeriod} returns · {f.returnRate.toFixed(1)}% return rate</p>
        </Card>
        <Card>
          <p className="text-sm font-medium text-slate-700">This Month vs Last</p>
          <p className="mt-2 text-2xl font-semibold">{formatMoney(f.monthRevenue)}</p>
          <p className={`mt-1 text-xs font-medium ${f.monthOverMonth >= 0 ? "text-green-700" : "text-red-700"}`}>{f.monthOverMonth >= 0 ? "+" : ""}{f.monthOverMonth.toFixed(1)}% vs {formatMoney(f.lastMonthRevenue)}</p>
        </Card>
      </div>

      <Card id="trend" className="mt-4 scroll-mt-6">
        <h3 className="mb-3 flex items-center gap-1.5 text-base font-semibold">
          Revenue &amp; Gross Profit Trend
          <InfoHelp size="sm" title="Revenue &amp; Gross Profit Trend">
            Daily revenue and gross profit across the selected date range, so you can spot trends or unusually strong/weak days.
          </InfoHelp>
        </h3>
        <RevenueTrendChart data={dailyRevenue} />
      </Card>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <Card>
          <h3 className="mb-3 flex items-center gap-1.5 text-base font-semibold">
            Income Statement
            <InfoHelp size="sm" title="Income Statement">
              A simple P&amp;L for the selected range: revenue minus cost of goods sold, returns, and other expenses (operating costs + tax), down to net income.
            </InfoHelp>
          </h3>
          <div className="grid gap-2 text-sm text-slate-800">
            <p className="flex justify-between"><span>Total Revenue</span><span>{formatMoney(f.revenue)}</span></p>
            <p className="flex justify-between text-slate-600"><span>Cost of Goods Sold</span><span>-{formatMoney(f.cogs)}</span></p>
            <p className="flex justify-between border-t border-slate-300 pt-2 font-semibold"><span>Gross Profit</span><span>{formatMoney(f.grossProfit)}</span></p>
            <p className="flex justify-between text-slate-600"><span>Returns ({f.returnCountInPeriod})</span><span>-{formatMoney(f.refunds)}</span></p>
            <p className="flex justify-between text-slate-600"><span>Other Expenses (opex + tax)</span><span>-{formatMoney(f.otherExpenses)}</span></p>
            <p className="flex justify-between border-t border-slate-300 pt-2 text-base font-semibold text-slate-950"><span>Net Income</span><span>{formatMoney(f.netProfit)}</span></p>
          </div>
        </Card>

        <Card>
          <h3 className="mb-3 flex items-center gap-1.5 text-base font-semibold">
            Sales by Item
            <InfoHelp size="sm" title="Sales by Item">
              The best-selling items in the selected date range by revenue, phones and accessories combined.
            </InfoHelp>
          </h3>
          <SalesByItemChart data={salesByItem} />
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-2 py-2">Item</th>
                  <th className="px-2 py-2">Quantity Sold</th>
                  <th className="px-2 py-2">Total Sales</th>
                </tr>
              </thead>
              <tbody>
                {salesByItem.slice(0, 10).map((seller) => (
                  <tr key={seller.label} className="border-b border-slate-200">
                    <td className="px-2 py-2">{seller.label}</td>
                    <td className="px-2 py-2">{seller.qty}</td>
                    <td className="px-2 py-2">{formatMoney(seller.revenue)}</td>
                  </tr>
                ))}
                {!salesByItem.length ? (
                  <tr>
                    <td className="px-2 py-4 text-slate-600" colSpan={3}>No completed sales in this period.</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
            {salesByItem.length > 10 ? <p className="mt-2 text-xs text-slate-500">+{salesByItem.length - 10} more items</p> : null}
          </div>
        </Card>
      </div>

      <h2 id="breakdowns" className="mb-2 mt-6 flex scroll-mt-6 items-center gap-1.5 text-sm font-semibold uppercase tracking-wide text-slate-500">
        Sales breakdowns ({fromValue} to {toValue})
        <InfoHelp size="sm" title="Sales breakdowns">Where the revenue in the selected range came from: brands, models, customers, staff and sale type, plus cash collected by payment method and expenses by category.</InfoHelp>
      </h2>
      <ReportBreakdowns extras={extras} showCost fromValue={fromValue} toValue={toValue} />

      <h2 id="balances" className="mb-2 mt-6 flex scroll-mt-6 items-center gap-1.5 text-sm font-semibold uppercase tracking-wide text-slate-500">
        Receivables &amp; Payables (current)
        <InfoHelp size="sm" title="Receivables &amp; Payables">
          A live snapshot, not scoped to the date range above: what customers still owe you on unpaid/partial invoices, and what you still owe suppliers across lots that aren&apos;t fully paid off.
        </InfoHelp>
      </h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <p className="text-sm font-medium text-slate-700">Accounts Receivable</p>
          <p className="mt-2 text-3xl font-semibold">{formatMoney(f.accountsReceivable)}</p>
          <p className="mt-1 text-xs text-slate-600">Outstanding on {f.unpaidInvoiceCount} unpaid/partial invoices</p>
        </Card>
        <Card>
          <p className="text-sm font-medium text-slate-700">Accounts Payable</p>
          <p className="mt-2 text-3xl font-semibold">{formatMoney(f.accountsPayable)}</p>
          <p className="mt-1 text-xs text-slate-600">Owed to suppliers across {f.lotsOwedCount} lots</p>
        </Card>
      </div>

      <h2 id="inventory" className="mb-2 mt-6 flex scroll-mt-6 items-center gap-1.5 text-sm font-semibold uppercase tracking-wide text-slate-500">
        Inventory Valuation (current)
        <InfoHelp size="sm" title="Inventory Valuation">
          What&apos;s currently sitting in stock is worth, at cost and at retail — also a live snapshot, not scoped to the date range above.
        </InfoHelp>
      </h2>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <p className="text-sm font-medium text-slate-700">Inventory at Cost</p>
          <p className="mt-2 text-3xl font-semibold">{formatMoney(inv.totalInventoryCost)}</p>
        </Card>
        <Card>
          <p className="text-sm font-medium text-slate-700">Inventory at Retail</p>
          <p className="mt-2 text-3xl font-semibold">{formatMoney(inv.totalInventoryRetail)}</p>
        </Card>
        <Card>
          <p className="text-sm font-medium text-slate-700">Potential Margin</p>
          <p className="mt-2 text-3xl font-semibold">{formatMoney(inv.totalInventoryRetail - inv.totalInventoryCost)}</p>
          <p className="mt-1 text-xs text-slate-600">If all current stock sells at retail</p>
        </Card>
        <Card>
          <p className="text-sm font-medium text-slate-700">Aging Stock ({AGING_DAYS}+ days)</p>
          <p className="mt-2 text-3xl font-semibold">{inv.agingCount}</p>
          <p className="mt-1 text-xs text-slate-600">Phones in stock without moving</p>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card>
          <h3 className="mb-3 flex items-center gap-1.5 text-base font-semibold">
            Inventory by Category
            <InfoHelp size="sm" title="Inventory by Category">
              Current stock broken down by category, showing unit counts and cost vs. retail value for each.
            </InfoHelp>
          </h3>
          <InventoryValuationChart data={inv.inventoryByCategory} />
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-2 py-2">Category</th>
                  <th className="px-2 py-2">Units</th>
                  <th className="px-2 py-2">Cost Value</th>
                  <th className="px-2 py-2">Retail Value</th>
                </tr>
              </thead>
              <tbody>
                {inv.inventoryByCategory.map((row) => (
                  <tr key={row.category} className="border-b border-slate-200">
                    <td className="px-2 py-2">{row.category}</td>
                    <td className="px-2 py-2">{row.units}</td>
                    <td className="px-2 py-2">{formatMoney(row.cost)}</td>
                    <td className="px-2 py-2">{formatMoney(row.retail)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card>
          <h3 className="mb-3 flex items-center gap-1.5 text-base font-semibold">
            Low Stock Alerts
            <InfoHelp size="sm" title="Low Stock Alerts">
              Every model or accessory whose in-stock count is at or below its low-stock threshold, right now.
            </InfoHelp>
          </h3>
          {inv.lowStockItems.length ? (
            <div className="grid gap-1.5 text-sm">
              {inv.lowStockItems.map((item) => (
                <div key={item.label} className="flex items-center justify-between rounded-lg border border-red-200 bg-red-50 px-3 py-1.5">
                  <span className="text-slate-800">{item.label}</span>
                  <span className="font-medium text-red-700">{item.inStock} / {item.threshold}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-slate-600">Nothing below threshold right now.</p>
          )}
        </Card>
      </div>

      <div className="mt-4">
        <Card>
          <h3 className="mb-3 flex items-center gap-1.5 text-base font-semibold">
            Aging Stock Detail
            <InfoHelp size="sm" title="Aging Stock Detail">
              Phones that have been sitting in stock for {AGING_DAYS} days or more without selling — a signal to consider a price adjustment or promotion.
            </InfoHelp>
          </h3>
          {inv.agingPhones.length ? (
            <div className="grid gap-1.5 text-sm">
              {inv.agingPhones.slice(0, 8).map((phone) => (
                <div key={phone.label} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-1.5">
                  <span className="text-slate-800">{phone.label}</span>
                  <span className="text-slate-600">{phone.days}d</span>
                </div>
              ))}
              {inv.agingPhones.length > 8 ? <p className="text-xs text-slate-500">+{inv.agingPhones.length - 8} more</p> : null}
            </div>
          ) : (
            <p className="text-sm text-slate-600">No stock sitting longer than {AGING_DAYS} days.</p>
          )}
        </Card>
      </div>
    </div>
  );
}
