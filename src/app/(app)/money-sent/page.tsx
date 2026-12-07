import Link from "next/link";
import { getServerSession } from "next-auth";
import type { Prisma } from "@prisma/client";
import { requireUser } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { authOptions } from "@/lib/auth";
import { formatMoney } from "@/lib/currency";
import { ifMoneyTables, loadTransferRows } from "@/lib/money-transfer-data";
import { addTransferSlips, createMoneyTransfer, deleteMoneyTransfer, removeTransferSlip, startSlipUpload, updateMoneyTransfer, uploadSlipDirect } from "@/lib/money-transfer-actions";
import { addDays, addMonths, bucketSent, CURRENCIES, currencyStats, dayRange, formatForeign, formatRate, isCurrency, resolveRange, sriLankaToday } from "@/lib/money-transfers";
import { parsePage, parsePageSize } from "@/lib/pagination";
import { getSignedDownloadUrl, isStorageKey } from "@/lib/storage";
import { Card } from "@/components/ui/card";
import { EntityDeleteButton, EntityEditButton } from "@/components/ui/entity-editor";
import { InfoHelp } from "@/components/ui/info-help";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { StatCard } from "@/components/ui/stat-card";
import { RateChart, SentChart } from "@/components/money-sent/charts";
import { SlipsDialog } from "@/components/money-sent/slips-dialog";
import { TransferForm } from "@/components/money-sent/transfer-form";

const FIELD = "w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const FIELD_LABEL = "grid min-w-0 gap-1 text-xs font-medium text-slate-600";
const percent = (value: number | null, signed = false) => (value === null ? "—" : `${signed && value > 0 ? "+" : ""}${value.toFixed(2)}%`);
const slipApi = { start: startSlipUpload, direct: uploadSlipDirect };

type Search = { from?: string; to?: string; currency?: string; search?: string; page?: string; pageSize?: string };

export default async function MoneySentPage({ searchParams }: { searchParams: Search }) {
  await requireUser();
  const today = sriLankaToday();
  const header = (
    <PageHeader
      title="Money Sent"
      subtitle="LKR paid out in Sri Lanka against foreign currency received abroad"
      help={
        <p>
          Record each payment you make in Sri Lanka with the currency and amount received abroad for it, and attach the bank slips. The rate is worked out from the two amounts. This is a currency exchange, not an expense, so it doesn&apos;t
          change the profit in Reports.
        </p>
      }
    />
  );

  // Latest rate per currency, for the form's hint. Doubles as the "are the tables there yet" check.
  const latest = await ifMoneyTables(
    prisma.moneyTransfer.findMany({ where: { deletedAt: null }, orderBy: [{ sentDate: "desc" }, { createdAt: "desc" }], distinct: ["currency"], select: { currency: true, foreignAmount: true, lkrAmount: true } }),
    null
  );
  if (!latest) {
    return (
      <div>
        {header}
        <Card>
          <p className="text-sm text-slate-700">
            This page needs a database update before it can be used. Ask your developer to run <code>npx prisma migrate deploy</code>.
          </p>
        </Card>
      </div>
    );
  }

  const session = await getServerSession(authOptions);
  const { from, to } = resolveRange(searchParams.from, searchParams.to, today);
  const currency = isCurrency(searchParams.currency) ? searchParams.currency : "";
  const search = searchParams.search?.trim() || "";
  const page = parsePage(searchParams.page);
  const pageSize = parsePageSize(searchParams.pageSize);
  const contains = { contains: search, mode: "insensitive" as const };
  const where: Prisma.MoneyTransferWhereInput = {
    deletedAt: null,
    sentDate: dayRange(from, to),
    ...(currency ? { currency } : {}),
    ...(search ? { OR: [{ recipientName: contains }, { recipientAccount: contains }, { reference: contains }, { note: contains }] } : {}),
  };
  const [rows, transfers] = await Promise.all([
    loadTransferRows(where),
    prisma.moneyTransfer.findMany({ where, orderBy: [{ sentDate: "desc" }, { createdAt: "desc" }], skip: (page - 1) * pageSize, take: pageSize, include: { slips: { orderBy: { createdAt: "asc" } } } }),
  ]);
  const slipLinks = new Map(
    await Promise.all(transfers.flatMap((transfer) => transfer.slips).map(async (slip) => [slip.id, isStorageKey(slip.fileUrl) ? await getSignedDownloadUrl(slip.fileUrl) : slip.fileUrl] as const))
  );

  const total = rows.reduce((sum, row) => sum + row.lkrAmount, 0);
  const { unit, buckets } = bucketSent(rows, from, to);
  const stats = currencyStats(rows);
  const top = stats[0];

  const keep: Record<string, string> = { ...(currency ? { currency } : {}), ...(search ? { search } : {}) };
  const presets = [
    { label: "This month", from: `${today.slice(0, 7)}-01` },
    { label: "30 days", from: addDays(today, -29) },
    { label: "90 days", from: addDays(today, -89) },
    { label: "12 months", from: `${addMonths(today, -11).slice(0, 7)}-01` },
    { label: "This year", from: `${today.slice(0, 4)}-01-01` },
  ];

  const list = transfers.map((transfer) => {
    const day = transfer.sentDate.toISOString().slice(0, 10);
    const foreign = formatForeign(Number(transfer.foreignAmount), transfer.currency);
    const title = `${formatMoney(transfer.lkrAmount)} for ${foreign} · ${day}`;
    const actions = (
      <div className="flex flex-wrap gap-1.5">
        <SlipsDialog
          transferId={transfer.id}
          title={title}
          slips={transfer.slips.map((slip) => ({ id: slip.id, name: slip.fileName, url: slipLinks.get(slip.id)! }))}
          api={slipApi}
          addAction={addTransferSlips}
          removeAction={removeTransferSlip}
        />
        <EntityEditButton
          title="Edit transfer"
          subtitle={title}
          hidden={{ id: transfer.id }}
          action={updateMoneyTransfer}
          username={session?.user?.username}
          fields={[
            { name: "currency", label: "Currency", value: transfer.currency, type: "select", options: CURRENCIES.map((option) => ({ value: option.code, label: `${option.code} — ${option.name}` })), sensitive: true, required: true },
            { name: "foreignAmount", label: "Amount received", value: String(Number(transfer.foreignAmount)), type: "number", sensitive: true, required: true },
            { name: "lkrAmount", label: "Sent in LKR", value: String(Number(transfer.lkrAmount)), type: "number", sensitive: true, money: true, required: true },
            { name: "sentDate", label: "Date sent", value: day, type: "date", sensitive: true, required: true },
            { name: "recipientName", label: "Recipient", value: transfer.recipientName ?? "" },
            { name: "recipientAccount", label: "Bank account", value: transfer.recipientAccount ?? "" },
            { name: "reference", label: "Reference", value: transfer.reference ?? "" },
            { name: "note", label: "Note", value: transfer.note ?? "", type: "textarea" },
          ]}
        />
        <EntityDeleteButton
          title="Delete this transfer?"
          sensitive
          username={session?.user?.username}
          fields={{ id: transfer.id }}
          action={deleteMoneyTransfer}
          consequences={[`${title} is removed from the totals, charts and rates.`, "It goes to the Recycle Bin with its slips and can be restored for 30 days."]}
        />
      </div>
    );
    return { transfer, day, foreign, rate: formatRate(Number(transfer.lkrAmount) / Number(transfer.foreignAmount)), actions };
  });

  return (
    <div>
      {header}

      <Card className="mb-4">
        <h2 className="mb-3 text-lg font-semibold">Record a transfer</h2>
        <TransferForm action={createMoneyTransfer} slips={slipApi} today={today} lastRates={Object.fromEntries(latest.map((row) => [row.currency, Number(row.lkrAmount) / Number(row.foreignAmount)]))} />
      </Card>

      <Card className="mb-4">
        {/* Keyed by the filter, so a preset link also updates the fields shown here. */}
        <form method="get" key={`${from}|${to}|${currency}|${search}`} className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <label className={FIELD_LABEL}>
            From
            <input type="date" name="from" defaultValue={from} className={FIELD} />
          </label>
          <label className={FIELD_LABEL}>
            To
            <input type="date" name="to" defaultValue={to} className={FIELD} />
          </label>
          <label className={FIELD_LABEL}>
            Currency
            <select name="currency" defaultValue={currency} className={FIELD}>
              <option value="">All currencies</option>
              {CURRENCIES.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.code} — {option.name}
                </option>
              ))}
            </select>
          </label>
          <label className={FIELD_LABEL}>
            Search
            <input name="search" defaultValue={search} placeholder="Recipient, account, reference…" className={FIELD} />
          </label>
          <button className="btn btn-md btn-primary">Apply</button>
        </form>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {presets.map((preset) => (
            <Link key={preset.label} scroll={false} href={`/money-sent?${new URLSearchParams({ ...keep, from: preset.from, to: today })}`} className={`btn btn-sm ${preset.from === from && to === today ? "btn-primary" : "btn-secondary"}`}>
              {preset.label}
            </Link>
          ))}
          {currency || search ? (
            <Link scroll={false} href={`/money-sent?from=${from}&to=${to}`} className="btn btn-sm btn-secondary">
              Clear currency &amp; search
            </Link>
          ) : null}
        </div>
      </Card>

      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Sent in this period" value={formatMoney(total)} helper={`${from} to ${to}`} />
        <StatCard label="Transfers" value={String(rows.length)} helper={rows.length ? `Average ${formatMoney(total / rows.length)}` : "None in this period"} />
        <StatCard
          label={top ? `${top.currency} received` : "Received abroad"}
          value={top ? formatForeign(top.foreignTotal, top.currency) : "—"}
          helper={top ? (stats.length > 1 ? `Largest of ${stats.length} currencies, see the table below` : `Average rate ${formatRate(top.averageRate)}`) : "No transfers"}
        />
        <StatCard
          label={top ? `${top.currency} rate volatility` : "Rate volatility"}
          value={percent(top?.volatilityPct ?? null)}
          helper={top && top.volatilityPct !== null ? "Typical move between transfer days" : "Needs transfers on 3 different days"}
        />
      </div>

      <Card className="mb-4">
        <h2 className="mb-3 text-lg font-semibold">LKR sent per {unit}</h2>
        <SentChart buckets={buckets} />
      </Card>

      {stats.length ? (
        <Card className="mb-4">
          <h2 className="mb-3 flex items-center gap-1.5 text-lg font-semibold">
            Exchange rates &amp; volatility
            <InfoHelp size="sm" title="Exchange rates & volatility">
              Rates are LKR per 1 unit of the currency, from your own transfers (not a bank or market feed). Several transfers on one day count as one rate. Volatility is the standard deviation of the percentage move from one transfer day to the
              next.
            </InfoHelp>
          </h2>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-2 py-2">Currency</th>
                  {["Received", "LKR sent", "Average", "Latest", "Low – high", "Change", "Volatility"].map((name) => (
                    <th key={name} className="px-2 py-2 text-right">
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {stats.map((row) => (
                  <tr key={row.currency} className="whitespace-nowrap border-b border-slate-100 text-right">
                    <td className="px-2 py-2 text-left font-medium">{row.currency}</td>
                    <td className="px-2 py-2" data-sort={row.foreignTotal}>{formatForeign(row.foreignTotal, row.currency)}</td>
                    <td className="px-2 py-2" data-sort={row.lkrTotal}>{formatMoney(row.lkrTotal)}</td>
                    <td className="px-2 py-2">{formatRate(row.averageRate)}</td>
                    <td className="px-2 py-2">{formatRate(row.latestRate)}</td>
                    <td className="px-2 py-2" data-sort={row.lowRate}>{formatRate(row.lowRate)} – {formatRate(row.highRate)}</td>
                    <td className="px-2 py-2">{percent(row.changePct, true)}</td>
                    <td className="px-2 py-2">{percent(row.volatilityPct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4 grid gap-4 xl:grid-cols-2">
            {stats
              .filter((row) => row.points.length > 1)
              .map((row) => (
                <div key={row.currency} className="min-w-0">
                  <p className="mb-1 text-sm font-medium text-slate-700">
                    LKR per 1 {row.currency} <span className="font-normal text-slate-500">(dashed line: average)</span>
                  </p>
                  <RateChart stats={row} />
                </div>
              ))}
          </div>
        </Card>
      ) : null}

      <Card>
        {/* Phones and tablets: one block per transfer with every figure on screen; wide screens: the table. */}
        <ul className="grid gap-3 text-sm md:grid-cols-2 md:gap-x-6 xl:hidden" data-testid="transfer-list">
          {list.map(({ transfer, day, foreign, rate, actions }) => (
            <li key={transfer.id} className="grid content-start gap-2 border-b border-slate-200 pb-3">
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0">
                  <span className="block font-semibold text-slate-900">{formatMoney(transfer.lkrAmount)}</span>
                  <span className="block text-slate-600">{foreign} @ {rate}</span>
                </span>
                <span className="shrink-0 text-xs text-slate-500">{day}</span>
              </div>
              {[transfer.recipientName, transfer.recipientAccount, transfer.reference, transfer.note].some(Boolean) ? (
                <p className="break-words text-xs text-slate-600">{[transfer.recipientName, transfer.recipientAccount, transfer.reference, transfer.note].filter(Boolean).join(" · ")}</p>
              ) : null}
              {actions}
            </li>
          ))}
          {!list.length ? <li className="text-slate-600">No transfers match this filter.</li> : null}
        </ul>
        <div className="hidden overflow-x-auto xl:block">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <th className="px-2 py-2">Date</th>
                <th className="px-2 py-2 text-right">Received</th>
                <th className="px-2 py-2 text-right">LKR sent</th>
                <th className="px-2 py-2 text-right">Rate</th>
                <th className="px-2 py-2">Recipient</th>
                <th className="px-2 py-2">Reference / note</th>
                <th className="px-2 py-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.map(({ transfer, day, foreign, rate, actions }) => (
                  <tr key={transfer.id} className="border-b border-slate-200">
                    <td className="whitespace-nowrap px-2 py-2">{day}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-right" data-sort={Number(transfer.foreignAmount)}>{foreign}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-right font-medium" data-sort={Number(transfer.lkrAmount)}>{formatMoney(transfer.lkrAmount)}</td>
                    <td className="px-2 py-2 text-right">{rate}</td>
                    <td className="px-2 py-2">
                      {transfer.recipientName || (transfer.recipientAccount ? "" : "-")}
                      {transfer.recipientAccount ? <span className="block text-xs text-slate-500">{transfer.recipientAccount}</span> : null}
                    </td>
                    <td className="wrap-cell px-2 py-2">{[transfer.reference, transfer.note].filter(Boolean).join(" · ") || "-"}</td>
                    <td className="px-2 py-2">
                      {actions}
                    </td>
                  </tr>
              ))}
              {!list.length ? (
                <tr>
                  <td colSpan={7} className="px-2 py-5 text-slate-600">
                    No transfers match this filter.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>
      <Pagination page={page} pageSize={pageSize} total={rows.length} query={{ ...keep, from, to }} />
    </div>
  );
}
