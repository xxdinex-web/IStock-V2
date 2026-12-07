import Link from "next/link";
import { Eye } from "lucide-react";
import type { Prisma } from "@prisma/client";
import { currentUser, requireUser } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { formatMoney } from "@/lib/currency";
import { chartRows, ifMoneyTables, loadLinkedSets, loadReceivedNodes, loadSentNodes } from "@/lib/money-transfer-data";
import { createMoneyGroup, createMoneyRecord, listMoneyGroups } from "@/lib/money-transfer-actions";
import { addDays, addMonths, bucketSent, currencyStats, dayRange, formatForeign, formatRate, GROUP_SORTS, isCurrency, resolveRange, sortGroups, sriLankaToday, totalsByCurrency } from "@/lib/money-transfers";
import { parsePage, parsePageSize } from "@/lib/pagination";
import { Card } from "@/components/ui/card";
import { InfoHelp } from "@/components/ui/info-help";
import { LayoutSwitch } from "@/components/ui/layout-switch";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { StatCard } from "@/components/ui/stat-card";
import { RateChart, SentChart } from "@/components/money-sent/charts";
import { GroupForm } from "@/components/money-sent/group-form";
import { GroupPicker } from "@/components/money-sent/group-picker";
import { currencyOptions, dayOf, groupUrl, HEAD, joined, moneyRecords, RecordsList, slipApi, type Row } from "@/components/money-sent/records";
import { TransferForm } from "@/components/money-sent/transfer-form";

const FIELD = "w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const FIELD_LABEL = "grid min-w-0 gap-1 text-xs font-medium text-slate-600";
const percent = (value: number | null, signed = false) => (value === null ? "—" : `${signed && value > 0 ? "+" : ""}${value.toFixed(2)}%`);
const listed = (totals: { currency: string; total: number }[]) => totals.map((entry) => formatForeign(entry.total, entry.currency)).join(" · ");

const VIEWS = { sent: "Sent", received: "Received", groups: "Groups" };
type View = keyof typeof VIEWS;
type Search = { view?: string; from?: string; to?: string; currency?: string; search?: string; group?: string; links?: string; sort?: string; layout?: string; page?: string; pageSize?: string };

const RECORD_SORTS = [
  { value: "newest", label: "Date: newest first" },
  { value: "oldest", label: "Date: oldest first" },
  { value: "amount", label: "Amount: highest first" },
  { value: "amount-asc", label: "Amount: lowest first" },
  { value: "name", label: "Name: A to Z" },
];

export default async function MoneySentPage({ searchParams }: { searchParams: Search }) {
  await requireUser();
  const today = sriLankaToday();
  const header = (
    <PageHeader
      title="Money Sent & Received"
      subtitle="LKR paid out in Sri Lanka, and the foreign currency received abroad for it"
      help={
        <p>
          Record money sent and money received, together or on their own, and link them: one payment can cover several receipts and the other way round. The rate comes from everything linked together. This is a currency exchange, not an expense, so
          it doesn&apos;t change the profit in Reports.
        </p>
      }
    />
  );

  // Doubles as the "are the tables there yet" check.
  const sets = await ifMoneyTables(loadLinkedSets(), null);
  if (!sets) {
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

  const username = (await currentUser())?.username;
  const view: View = searchParams.view === "received" || searchParams.view === "groups" ? searchParams.view : "sent";
  const [groupCount, group, allGroups] = await Promise.all([
    prisma.moneyGroup.count({ where: { deletedAt: null } }),
    searchParams.group ? prisma.moneyGroup.findFirst({ where: { id: searchParams.group, deletedAt: null } }) : null,
    // Only the Groups tab needs them all, to order them by their totals.
    view === "groups"
      ? prisma.moneyGroup.findMany({
          where: { deletedAt: null },
          orderBy: [{ fromDate: "desc" }, { name: "asc" }],
          include: { sent: { where: { deletedAt: null }, select: { lkrAmount: true } }, received: { where: { deletedAt: null }, select: { currency: true, foreignAmount: true } } },
        })
      : [],
  ]);
  // Opening a group shows its whole period.
  const { from, to } = resolveRange(searchParams.from ?? (group ? dayOf(group.fromDate) : undefined), searchParams.to ?? (group ? dayOf(group.toDate) : undefined), today);
  const currency = isCurrency(searchParams.currency) ? searchParams.currency : "";
  const search = searchParams.search?.trim() || "";
  const unlinkedOnly = searchParams.links === "none";
  const sorts: readonly { value: string; label: string }[] = view === "groups" ? GROUP_SORTS : RECORD_SORTS;
  const sort = sorts.some((option) => option.value === searchParams.sort) ? searchParams.sort! : "newest";
  const page = parsePage(searchParams.page);
  const pageSize = parsePageSize(searchParams.pageSize);
  const contains = { contains: search, mode: "insensitive" as const };

  const sentWhere: Prisma.MoneySentWhereInput = {
    deletedAt: null,
    sentDate: dayRange(from, to),
    ...(group ? { groupId: group.id } : {}),
    ...(currency ? { links: { some: { received: { currency, deletedAt: null } } } } : {}),
    ...(search ? { OR: [{ recipientName: contains }, { recipientAccount: contains }, { reference: contains }, { note: contains }] } : {}),
  };
  const receivedWhere: Prisma.MoneyReceivedWhereInput = {
    deletedAt: null,
    receivedDate: dayRange(from, to),
    ...(group ? { groupId: group.id } : {}),
    ...(currency ? { currency } : {}),
    ...(search ? { OR: [{ payerName: contains }, { payerAccount: contains }, { reference: contains }, { note: contains }] } : {}),
  };
  const [sentRows, receivedRows] = await Promise.all([loadSentNodes(sentWhere), loadReceivedNodes(receivedWhere)]);

  const linkedSent = new Map(sets.flatMap((set) => set.sentIds.map((id) => [id, set] as const)));
  const linkedReceived = new Map(sets.flatMap((set) => set.receivedIds.map((id) => [id, set] as const)));
  const total = sentRows.reduce((sum, row) => sum + row.lkrAmount, 0);
  const receivedTotals = totalsByCurrency(receivedRows);
  const openSent = sentRows.filter((row) => !linkedSent.has(row.id)).length;
  const openReceived = receivedRows.filter((row) => !linkedReceived.has(row.id)).length;
  const { unit, buckets } = bucketSent(chartRows(sentRows, sets), from, to);
  const shown = new Set(sentRows.map((row) => row.id));
  const stats = currencyStats(sets.flatMap((set) => (set.row && set.row.day >= from && set.row.day <= to && set.sentIds.some((id) => shown.has(id)) ? [set.row] : [])));
  const top = stats[0];
  // Latest rate per currency, for the form's hint.
  const lastRates: Record<string, number> = {};
  for (const { row } of [...sets].sort((a, b) => ((a.row?.day ?? "") < (b.row?.day ?? "") ? -1 : 1))) if (row) lastRates[row.currency] = row.lkrAmount / row.foreignAmount;

  const keep: Record<string, string> = { ...(currency ? { currency } : {}), ...(search ? { search } : {}), ...(group ? { group: group.id } : {}) };
  const list = searchParams.layout !== "grid";
  const layout: Record<string, string> = list ? {} : { layout: "grid" };
  const url = (params: Record<string, string>) => `/money-sent?${new URLSearchParams({ ...layout, ...params })}`;
  const presets = [
    { label: "This month", from: `${today.slice(0, 7)}-01` },
    { label: "30 days", from: addDays(today, -29) },
    { label: "90 days", from: addDays(today, -89) },
    { label: "12 months", from: `${addMonths(today, -11).slice(0, 7)}-01` },
    { label: "This year", from: `${today.slice(0, 4)}-01-01` },
  ];

  // ---- Sent and received lists ----
  const { listSent, listReceived, groupActions } = moneyRecords(username, sets);
  let rows: Row[] = [];
  let count = 0;
  const paging = { skip: (page - 1) * pageSize, take: pageSize };
  if (view === "sent") {
    count = unlinkedOnly ? openSent : sentRows.length;
    rows = await listSent(unlinkedOnly ? { AND: [sentWhere, { links: { none: { received: { deletedAt: null } } } }] } : sentWhere, sort, paging);
  } else if (view === "received") {
    count = unlinkedOnly ? openReceived : receivedRows.length;
    rows = await listReceived(unlinkedOnly ? { AND: [receivedWhere, { links: { none: { sent: { deletedAt: null } } } }] } : receivedWhere, sort, paging);
  }

  // ---- Groups: all of them, or those whose period touches the chosen days ----
  const groupCurrency = currency || "JPY";
  const inPeriod = (row: (typeof allGroups)[number]) => (!searchParams.from || dayOf(row.toDate) >= searchParams.from) && (!searchParams.to || dayOf(row.fromDate) <= searchParams.to);
  const groups = sortGroups(
    allGroups
      .filter((row) => inPeriod(row) && (!search || joined(row.name, row.note).toLowerCase().includes(search.toLowerCase())) && (!currency || row.received.some((entry) => entry.currency === currency)))
      .map((row) => ({
        id: row.id,
        name: row.name,
        note: row.note,
        from: dayOf(row.fromDate),
        to: dayOf(row.toDate),
        sentCount: row.sent.length,
        receivedCount: row.received.length,
        lkrSent: row.sent.reduce((sum, entry) => sum + Number(entry.lkrAmount), 0),
        received: totalsByCurrency(row.received.map((entry) => ({ currency: entry.currency, foreignAmount: Number(entry.foreignAmount) }))),
      })),
    sort,
    groupCurrency
  );
  if (view === "groups") count = groups.length;

  const tabs = (
    <nav className="mb-4 flex flex-wrap gap-1.5" aria-label="Lists">
      {(Object.keys(VIEWS) as View[]).map((key) => (
        <Link key={key} scroll={false} href={url(key === "groups" || view === "groups" ? { view: key } : { ...keep, view: key, from, to })} aria-current={view === key ? "page" : undefined} className={`btn btn-md ${view === key ? "btn-primary" : "btn-secondary"}`}>
          {VIEWS[key]}
          {key === "groups" ? ` (${groupCount})` : view === "groups" ? "" : ` (${key === "sent" ? sentRows.length : receivedRows.length})`}
        </Link>
      ))}
    </nav>
  );
  const sortField = (
    <label className={FIELD_LABEL}>
      Order by
      <select name="sort" defaultValue={sort} className={FIELD}>
        {sorts.map((option) => (
          <option key={option.value} value={option.value}>
            {option.value.startsWith("received") ? option.label.replace("Received", `${groupCurrency} received`) : option.label}
          </option>
        ))}
      </select>
    </label>
  );
  const currencyField = (
    <label className={FIELD_LABEL}>
      Currency
      <select name="currency" defaultValue={currency} className={FIELD}>
        <option value="">All currencies</option>
        {currencyOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
  const groupQuery: Record<string, string> = { ...keep, view: "groups", sort, ...(searchParams.from ? { from: searchParams.from } : {}), ...(searchParams.to ? { to: searchParams.to } : {}), };
  const shownGroups = groups.slice((page - 1) * pageSize, page * pageSize);
  const noGroups = allGroups.length ? "No groups match this filter." : "No groups yet. Create one above, then choose what belongs to it.";
  const query = { ...layout, ...(view === "groups" ? groupQuery : { ...keep, view, sort, ...(unlinkedOnly ? { links: "none" } : {}), from, to }) };
  const here = { ...query, page: String(page), pageSize: String(pageSize) };
  const layoutSwitch = <LayoutSwitch list={list} listHref={url({ ...here, layout: "list" })} gridHref={url({ ...here, layout: "grid" })} />;
  const actionsOf = (row: (typeof groups)[number]) => (
    <div className="flex flex-wrap gap-1.5">
      <Link href={groupUrl(row.id)} className="btn btn-xs btn-secondary">
        <Eye /> View
      </Link>
      {groupActions(row)}
    </div>
  );
  const groupsView = (
    <>
      <Card className="mb-4">
        <form method="get" key={`${searchParams.from}|${searchParams.to}|${currency}|${search}|${sort}|${list}`} className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-6">
          <input type="hidden" name="view" value="groups" />
          {list ? null : <input type="hidden" name="layout" value="grid" />}
          <label className={FIELD_LABEL}>
            Period from
            <input type="date" name="from" defaultValue={searchParams.from ?? ""} className={FIELD} />
          </label>
          <label className={FIELD_LABEL}>
            Period to
            <input type="date" name="to" defaultValue={searchParams.to ?? ""} className={FIELD} />
          </label>
          {currencyField}
          <label className={FIELD_LABEL}>
            Search
            <input name="search" defaultValue={search} placeholder="Group name or note" className={FIELD} />
          </label>
          {sortField}
          <button className="btn btn-md btn-primary">Apply</button>
        </form>
      </Card>
      <Card>
        {layoutSwitch}
        {list ? (
          <div className="hidden overflow-x-auto xl:block" data-testid="group-table">
            <table className="min-w-full text-sm">
              <thead>
                <tr className={HEAD}>
                  <th className="px-2 py-2">Name</th>
                  <th className="px-2 py-2">Period</th>
                  <th className="px-2 py-2 text-right">LKR sent</th>
                  <th className="px-2 py-2 text-right">Received</th>
                  <th className="px-2 py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {shownGroups.map((row) => (
                  <tr key={row.id} className="border-b border-slate-200 align-top">
                    <td className="wrap-cell px-2 py-2" data-sort={row.name}>
                      <Link href={groupUrl(row.id)} className="font-medium text-slate-900 hover:underline">
                        {row.name}
                      </Link>
                      {row.note ? <span className="block text-xs text-slate-500">{row.note}</span> : null}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2" data-sort={row.from}>
                      {row.from} to {row.to}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right" data-sort={row.lkrSent}>
                      <span className="block font-medium">{formatMoney(row.lkrSent)}</span>
                      <Link href={groupUrl(row.id, "sent")} className="text-xs text-slate-500 underline">
                        {row.sentCount} sent
                      </Link>
                    </td>
                    {/* Currencies can't be compared, so this sorts by one: the filter's, or yen. */}
                    <td className="px-2 py-2 text-right" data-sort={row.received.find((entry) => entry.currency === groupCurrency)?.total ?? 0}>
                      <span className="block font-medium">{listed(row.received) || "—"}</span>
                      <Link href={groupUrl(row.id, "received")} className="text-xs text-slate-500 underline">
                        {row.receivedCount} received
                      </Link>
                    </td>
                    <td className="px-2 py-2">{actionsOf(row)}</td>
                  </tr>
                ))}
                {!groups.length ? (
                  <tr>
                    <td colSpan={5} className="px-2 py-5 text-slate-600">
                      {noGroups}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        ) : null}
        <ul className={`grid gap-4 lg:grid-cols-2 ${list ? "xl:hidden" : ""}`} data-testid="group-list">
          {shownGroups.map((row) => {
            return (
              <li key={row.id} className="grid min-w-0 content-start gap-3 rounded-xl border border-slate-200 p-4 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-x-3">
                  <h3 className="min-w-0 break-words text-base font-semibold text-slate-900">
                    <Link href={groupUrl(row.id)} className="hover:underline">
                      {row.name}
                    </Link>
                  </h3>
                  <span className="text-xs text-slate-500">
                    {row.from} to {row.to}
                  </span>
                </div>
                {row.note ? <p className="break-words text-slate-600">{row.note}</p> : null}
                <dl className="grid gap-2 sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="text-xs text-slate-500">
                      <Link href={groupUrl(row.id, "sent")} className="underline">
                        Sent ({row.sentCount})
                      </Link>
                    </dt>
                    <dd className="break-words font-semibold text-slate-900">{formatMoney(row.lkrSent)}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-xs text-slate-500">
                      <Link href={groupUrl(row.id, "received")} className="underline">
                        Received ({row.receivedCount})
                      </Link>
                    </dt>
                    <dd className="break-words font-semibold text-slate-900">{listed(row.received) || "—"}</dd>
                  </div>
                </dl>
                {actionsOf(row)}
              </li>
            );
          })}
          {!groups.length ? <li className="text-sm text-slate-600">{noGroups}</li> : null}
        </ul>
      </Card>
    </>
  );

  const summary = (
    <>
      <Card className="mb-4">
        {/* Keyed by the filter, so a preset link also updates the fields shown here. */}
        <form method="get" key={`${from}|${to}|${currency}|${search}|${group?.id}|${sort}|${list}`} className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <input type="hidden" name="view" value={view} />
          {list ? null : <input type="hidden" name="layout" value="grid" />}
          {unlinkedOnly ? <input type="hidden" name="links" value="none" /> : null}
          <label className={FIELD_LABEL}>
            From
            <input type="date" name="from" defaultValue={from} className={FIELD} />
          </label>
          <label className={FIELD_LABEL}>
            To
            <input type="date" name="to" defaultValue={to} className={FIELD} />
          </label>
          {currencyField}
          <div className={FIELD_LABEL}>
            Show group
            <GroupPicker name="group" list={listMoneyGroups} initial={group && { id: group.id, name: group.name }} emptyLabel="All records" />
          </div>
          <label className={FIELD_LABEL}>
            Search
            <input name="search" defaultValue={search} placeholder="Name, account, reference…" className={FIELD} />
          </label>
          {sortField}
          <button className="btn btn-md btn-primary sm:col-span-2">Apply</button>
        </form>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {presets.map((preset) => (
            <Link key={preset.label} scroll={false} href={url({ ...keep, view, sort, from: preset.from, to: today })} className={`btn btn-sm ${preset.from === from && to === today ? "btn-primary" : "btn-secondary"}`}>
              {preset.label}
            </Link>
          ))}
          {currency || search || group ? (
            <Link scroll={false} href={url({ view, from, to })} className="btn btn-sm btn-secondary">
              Clear currency, group &amp; search
            </Link>
          ) : null}
        </div>
      </Card>

      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={group ? `Sent in ${group.name}` : "Sent in this period"} value={formatMoney(total)} helper={`${sentRows.length} payment${sentRows.length === 1 ? "" : "s"} · ${from} to ${to}`} />
        <StatCard
          label={group ? `Received in ${group.name}` : "Received in this period"}
          value={receivedTotals.length ? formatForeign(receivedTotals[0].total, receivedTotals[0].currency) : "—"}
          helper={receivedTotals.length > 1 ? `Also ${listed(receivedTotals.slice(1))}` : `${receivedRows.length} receipt${receivedRows.length === 1 ? "" : "s"}`}
        />
        <StatCard
          label="Not linked yet"
          value={String(openSent + openReceived)}
          helper={openSent + openReceived ? `${openSent} sent · ${openReceived} received. Not in the rates until linked` : "Everything is linked"}
          attention={openSent + openReceived > 0}
          href={url({ ...keep, view: openSent || !openReceived ? "sent" : "received", from, to, links: "none" })}
        />
        <StatCard label={top ? `${top.currency} rate volatility` : "Rate volatility"} value={percent(top?.volatilityPct ?? null)} helper={top && top.volatilityPct !== null ? "Typical move between days" : "Needs linked payments on 3 different days"} />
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
              Only linked records count here. Everything linked together gives one rate: all its LKR ÷ all its foreign currency, on the day of its last payment. Links that mix currencies have no rate. Rates are your own, not a bank or market feed.
              Volatility is the standard deviation of the percentage move from one such day to the next.
            </InfoHelp>
          </h2>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className={HEAD}>
                  <th className="px-2 py-2">Currency</th>
                  {["Linked received", "Linked LKR sent", "Average", "Latest", "Low – high", "Change", "Volatility"].map((name) => (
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
    </>
  );

  const recordsView = (
    <Card>
      {unlinkedOnly ? (
        <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-slate-700">
          Showing only records that aren&apos;t linked yet.
          <Link scroll={false} href={url({ ...keep, view, from, to })} className="btn btn-sm btn-secondary">
            Show all
          </Link>
        </p>
      ) : null}
      {layoutSwitch}
      <RecordsList list={list} kind={view === "received" ? "received" : "sent"} rows={rows} empty="No records match this filter." />
    </Card>
  );

  return (
    <div>
      {header}
      {tabs}
      <Card className="mb-4">
        <h2 className="mb-3 text-lg font-semibold">{view === "groups" ? "New group" : "Record money"}</h2>
        {view === "groups" ? (
          <GroupForm action={createMoneyGroup} from={`${today.slice(0, 7)}-01`} to={addDays(addMonths(`${today.slice(0, 7)}-01`, 1), -1)} />
        ) : (
          <TransferForm action={createMoneyRecord} slips={slipApi} today={today} lastRates={lastRates} groups={{ list: listMoneyGroups, create: createMoneyGroup }} />
        )}
      </Card>
      {view === "groups" ? groupsView : summary}
      {/* Again here, because the lists are a long way below the tabs at the top. */}
      {view === "groups" ? null : tabs}
      {view === "groups" ? null : recordsView}
      <Pagination page={page} pageSize={pageSize} total={count} query={query} />
    </div>
  );
}
