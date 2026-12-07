import type { ReactNode } from "react";
import Link from "next/link";
import { Link2 } from "lucide-react";
import type { Prisma } from "@prisma/client";
import { currentUser, requireUser } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { formatMoney } from "@/lib/currency";
import { chartRows, ifMoneyTables, loadLinkedSets, loadReceivedNodes, loadSentNodes } from "@/lib/money-transfer-data";
import { addMoneySlips, createMoneyGroup, createMoneyRecord, deleteMoneyRecord, listMoneyPicks, removeMoneySlip, saveMoneyPicks, startSlipUpload, updateMoneyRecord, uploadSlipDirect, type PickTarget } from "@/lib/money-transfer-actions";
import { addDays, addMonths, bucketSent, CURRENCIES, currencyStats, dayRange, formatForeign, formatRate, GROUP_SORTS, isCurrency, resolveRange, sortGroups, sriLankaToday, totalsByCurrency } from "@/lib/money-transfers";
import { parsePage, parsePageSize } from "@/lib/pagination";
import { getSignedDownloadUrl, isStorageKey } from "@/lib/storage";
import { Card } from "@/components/ui/card";
import { EntityDeleteButton, EntityEditButton, type EditorField } from "@/components/ui/entity-editor";
import { InfoHelp } from "@/components/ui/info-help";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { StatCard } from "@/components/ui/stat-card";
import { RateChart, SentChart } from "@/components/money-sent/charts";
import { GroupForm } from "@/components/money-sent/group-form";
import { PicksDialog } from "@/components/money-sent/picks-dialog";
import { SlipsDialog } from "@/components/money-sent/slips-dialog";
import { TransferForm } from "@/components/money-sent/transfer-form";

const FIELD = "w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const FIELD_LABEL = "grid min-w-0 gap-1 text-xs font-medium text-slate-600";
const HEAD = "border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500";
const percent = (value: number | null, signed = false) => (value === null ? "—" : `${signed && value > 0 ? "+" : ""}${value.toFixed(2)}%`);
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const joined = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");
const listed = (totals: { currency: string; total: number }[]) => totals.map((entry) => formatForeign(entry.total, entry.currency)).join(" · ");
const slipApi = { start: startSlipUpload, direct: uploadSlipDirect };
const currencyOptions = CURRENCIES.map((option) => ({ value: option.code as string, label: `${option.code} — ${option.name}` }));

const VIEWS = { sent: "Sent", received: "Received", groups: "Groups" };
type View = keyof typeof VIEWS;
type Kind = "sent" | "received" | "group";
type Search = { view?: string; from?: string; to?: string; currency?: string; search?: string; group?: string; links?: string; sort?: string; page?: string; pageSize?: string };
/** A sent or a received, ready to show: both lists have the same columns. */
type Row = { id: string; day: string; amount: number; amountText: string; links: string[]; rate: string; name: string | null; account: string | null; about: string; group: { id: string; name: string } | null; actions: ReactNode };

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
  const allGroups = await prisma.moneyGroup.findMany({
    where: { deletedAt: null },
    orderBy: [{ fromDate: "desc" }, { name: "asc" }],
    include: { sent: { where: { deletedAt: null }, select: { lkrAmount: true } }, received: { where: { deletedAt: null }, select: { currency: true, foreignAmount: true } } },
  });
  const group = allGroups.find((row) => row.id === searchParams.group);
  // Opening a group shows its whole period.
  const { from, to } = resolveRange(searchParams.from ?? (group && dayOf(group.fromDate)), searchParams.to ?? (group && dayOf(group.toDate)), today);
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
  const url = (params: Record<string, string>) => `/money-sent?${new URLSearchParams(params)}`;
  const presets = [
    { label: "This month", from: `${today.slice(0, 7)}-01` },
    { label: "30 days", from: addDays(today, -29) },
    { label: "90 days", from: addDays(today, -89) },
    { label: "12 months", from: `${addMonths(today, -11).slice(0, 7)}-01` },
    { label: "This year", from: `${today.slice(0, 4)}-01-01` },
  ];

  const picks = (target: PickTarget, label: string, title: string, subtitle: string, help: string) => (
    <PicksDialog
      target={target}
      title={title}
      subtitle={subtitle}
      help={help}
      username={username}
      list={listMoneyPicks}
      save={saveMoneyPicks}
      label={
        <>
          <Link2 /> {label}
        </>
      }
    />
  );
  // Every field is sensitive here: any edit is reviewed, needs the password and is audited.
  const editButton = (kind: Kind, id: string, title: string, subtitle: string, fields: EditorField[]) => (
    <EntityEditButton title={title} subtitle={subtitle} hidden={{ kind, id }} action={updateMoneyRecord} username={username} fields={fields.map((field) => ({ ...field, sensitive: true }))} />
  );
  const deleteButton = (kind: Kind, id: string, title: string, consequences: string[], kept?: string[]) => (
    <EntityDeleteButton title={title} sensitive username={username} fields={{ kind, id }} action={deleteMoneyRecord} consequences={consequences} kept={kept} />
  );
  const slipsButton = async (kind: "sent" | "received", id: string, title: string, slips: { id: string; fileName: string; fileUrl: string }[]) => {
    const links = await Promise.all(slips.map(async (slip) => ({ id: slip.id, name: slip.fileName, url: isStorageKey(slip.fileUrl) ? await getSignedDownloadUrl(slip.fileUrl) : slip.fileUrl })));
    return <SlipsDialog kind={kind} id={id} title={title} slips={links} api={slipApi} username={username} addAction={addMoneySlips} removeAction={removeMoneySlip} />;
  };

  // ---- Sent and received lists ----
  let rows: Row[] = [];
  let count = 0;
  const paging = { skip: (page - 1) * pageSize, take: pageSize };
  const direction = sort === "oldest" || sort === "amount-asc" || sort === "name" ? ("asc" as const) : ("desc" as const);
  const byName = { sort: direction, nulls: "last" as const };
  const liveSlips = { where: { deletedAt: null }, orderBy: { createdAt: "asc" as const } };
  const rateOf = (set: (typeof sets)[number] | undefined) => (!set ? "—" : set.row ? `${set.row.currency} ${formatRate(set.row.lkrAmount / set.row.foreignAmount)}` : "Mixed currencies");
  const binNote = "It goes to the Recycle Bin with its links and slips, and can be restored for 30 days.";

  if (view === "sent") {
    count = unlinkedOnly ? openSent : sentRows.length;
    const records = await prisma.moneySent.findMany({
      where: unlinkedOnly ? { AND: [sentWhere, { links: { none: { received: { deletedAt: null } } } }] } : sentWhere,
      ...paging,
      orderBy: [sort.startsWith("amount") ? { lkrAmount: direction } : sort === "name" ? { recipientName: byName } : { sentDate: direction }, { createdAt: "desc" }, { id: "asc" }],
      include: { slips: liveSlips, group: true, links: { where: { received: { deletedAt: null } }, include: { received: true }, orderBy: { createdAt: "asc" } } },
    });
    rows = await Promise.all(
      records.map(async (record) => {
        const title = `${formatMoney(record.lkrAmount)} sent ${dayOf(record.sentDate)}`;
        return {
          id: record.id,
          day: dayOf(record.sentDate),
          amount: Number(record.lkrAmount),
          amountText: formatMoney(record.lkrAmount),
          links: record.links.map(({ received }) => `${formatForeign(Number(received.foreignAmount), received.currency)} (${dayOf(received.receivedDate)})`),
          rate: rateOf(linkedSent.get(record.id)),
          name: record.recipientName,
          account: record.recipientAccount,
          about: joined(record.reference, record.note),
          group: record.group && !record.group.deletedAt ? record.group : null,
          actions: (
            <div className="flex flex-wrap gap-1.5">
              {picks({ owner: "sent", id: record.id, pick: "received" }, record.links.length ? `Linked (${record.links.length})` : "Link", "Link to money received", title, "Tick everything received abroad that this payment was for.")}
              {await slipsButton("sent", record.id, title, record.slips)}
              {editButton("sent", record.id, "Edit money sent", title, [
                { name: "lkrAmount", label: "Sent in LKR", value: String(Number(record.lkrAmount)), type: "number", money: true, required: true },
                { name: "sentDate", label: "Date sent", value: dayOf(record.sentDate), type: "date", required: true },
                { name: "recipientName", label: "Recipient", value: record.recipientName ?? "" },
                { name: "recipientAccount", label: "Bank account", value: record.recipientAccount ?? "" },
                { name: "reference", label: "Reference", value: record.reference ?? "" },
                { name: "note", label: "Note", value: record.note ?? "", type: "textarea" },
              ])}
              {deleteButton("sent", record.id, "Delete this money sent?", [`${title} is removed from the totals, charts and rates.`, binNote], record.links.length ? [`The linked money received (${record.links.length}).`] : undefined)}
            </div>
          ),
        };
      })
    );
  } else if (view === "received") {
    count = unlinkedOnly ? openReceived : receivedRows.length;
    const records = await prisma.moneyReceived.findMany({
      where: unlinkedOnly ? { AND: [receivedWhere, { links: { none: { sent: { deletedAt: null } } } }] } : receivedWhere,
      ...paging,
      // Amounts only compare within one currency, so they're ordered per currency.
      orderBy: [...(sort.startsWith("amount") ? [{ currency: "asc" as const }, { foreignAmount: direction }] : [sort === "name" ? { payerName: byName } : { receivedDate: direction }]), { createdAt: "desc" }, { id: "asc" }],
      include: { slips: liveSlips, group: true, links: { where: { sent: { deletedAt: null } }, include: { sent: true }, orderBy: { createdAt: "asc" } } },
    });
    rows = await Promise.all(
      records.map(async (record) => {
        const amountText = formatForeign(Number(record.foreignAmount), record.currency);
        const title = `${amountText} received ${dayOf(record.receivedDate)}`;
        return {
          id: record.id,
          day: dayOf(record.receivedDate),
          amount: Number(record.foreignAmount),
          amountText,
          links: record.links.map(({ sent }) => `${formatMoney(sent.lkrAmount)} (${dayOf(sent.sentDate)})`),
          rate: rateOf(linkedReceived.get(record.id)),
          name: record.payerName,
          account: record.payerAccount,
          about: joined(record.reference, record.note),
          group: record.group && !record.group.deletedAt ? record.group : null,
          actions: (
            <div className="flex flex-wrap gap-1.5">
              {picks({ owner: "received", id: record.id, pick: "sent" }, record.links.length ? `Linked (${record.links.length})` : "Link", "Link to money sent", title, "Tick every LKR payment that was made for this money.")}
              {await slipsButton("received", record.id, title, record.slips)}
              {editButton("received", record.id, "Edit money received", title, [
                { name: "currency", label: "Currency", value: record.currency, type: "select", options: currencyOptions, required: true },
                { name: "foreignAmount", label: "Amount received", value: String(Number(record.foreignAmount)), type: "number", required: true },
                { name: "receivedDate", label: "Date received", value: dayOf(record.receivedDate), type: "date", required: true },
                { name: "payerName", label: "Received from", value: record.payerName ?? "" },
                { name: "payerAccount", label: "Account received in", value: record.payerAccount ?? "" },
                { name: "reference", label: "Reference", value: record.reference ?? "" },
                { name: "note", label: "Note", value: record.note ?? "", type: "textarea" },
              ])}
              {deleteButton("received", record.id, "Delete this money received?", [`${title} is removed from the totals and rates.`, binNote], record.links.length ? [`The linked money sent (${record.links.length}).`] : undefined)}
            </div>
          ),
        };
      })
    );
  }

  // ---- Groups: all of them, or those whose period touches the chosen days ----
  const groupCurrency = currency || "JPY";
  const byPeriod = Boolean(searchParams.from || searchParams.to);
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
          {key === "groups" ? ` (${allGroups.length})` : view === "groups" ? "" : ` (${key === "sent" ? sentRows.length : receivedRows.length})`}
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
  const linkText = (row: Row) => (row.links.length ? <span className="break-words">{row.links.join(", ")}</span> : <span className="text-amber-700">Not linked yet</span>);
  const groupLink = (row: Row) =>
    row.group ? (
      <Link scroll={false} href={url({ view, group: row.group.id })} className="inline-block max-w-full truncate rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700 hover:underline">
        {row.group.name}
      </Link>
    ) : null;

  const groupsView = (
    <>
      <Card className="mb-4">
        <form method="get" key={`${searchParams.from}|${searchParams.to}|${currency}|${search}|${sort}`} className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-6">
          <input type="hidden" name="view" value="groups" />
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
        <ul className="grid gap-4 lg:grid-cols-2" data-testid="group-list">
          {groups.slice((page - 1) * pageSize, page * pageSize).map((row) => {
            const period = `${row.from} to ${row.to}`;
            const help = `Only records dated ${period} that aren't in another group can be added.`;
            return (
              <li key={row.id} className="grid min-w-0 content-start gap-3 rounded-xl border border-slate-200 p-4 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-x-3">
                  <h3 className="min-w-0 break-words text-base font-semibold text-slate-900">{row.name}</h3>
                  <span className="text-xs text-slate-500">{period}</span>
                </div>
                {row.note ? <p className="break-words text-slate-600">{row.note}</p> : null}
                <dl className="grid gap-2 sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="text-xs text-slate-500">
                      <Link href={url({ view: "sent", group: row.id })} className="underline">
                        Sent ({row.sentCount})
                      </Link>
                    </dt>
                    <dd className="break-words font-semibold text-slate-900">{formatMoney(row.lkrSent)}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-xs text-slate-500">
                      <Link href={url({ view: "received", group: row.id })} className="underline">
                        Received ({row.receivedCount})
                      </Link>
                    </dt>
                    <dd className="break-words font-semibold text-slate-900">{listed(row.received) || "—"}</dd>
                  </div>
                </dl>
                <div className="flex flex-wrap gap-1.5">
                  {picks({ owner: "group", id: row.id, pick: "sent" }, "Choose sent", "Money sent in this group", row.name, help)}
                  {picks({ owner: "group", id: row.id, pick: "received" }, "Choose received", "Money received in this group", row.name, help)}
                  {editButton("group", row.id, "Edit group", row.name, [
                    { name: "name", label: "Group name", value: row.name, required: true, wide: true },
                    { name: "fromDate", label: "First day", value: row.from, type: "date", required: true },
                    { name: "toDate", label: "Last day", value: row.to, type: "date", required: true },
                    { name: "note", label: "Note", value: row.note ?? "", type: "textarea" },
                  ])}
                  {deleteButton("group", row.id, `Delete the group "${row.name}"?`, ["The group goes to the Recycle Bin and can be restored for 30 days."], [`Its ${row.sentCount} sent and ${row.receivedCount} received records. They just aren't grouped any more.`])}
                </div>
              </li>
            );
          })}
          {!groups.length ? <li className="text-sm text-slate-600">{allGroups.length ? "No groups match this filter." : "No groups yet. Create one above, then choose what belongs to it."}</li> : null}
        </ul>
      </Card>
    </>
  );

  const summary = (
    <>
      <Card className="mb-4">
        {/* Keyed by the filter, so a preset link also updates the fields shown here. */}
        <form method="get" key={`${from}|${to}|${currency}|${search}|${group?.id}|${sort}`} className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <input type="hidden" name="view" value={view} />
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
          <label className={FIELD_LABEL}>
            Show group
            <select name="group" defaultValue={group?.id ?? ""} className={FIELD}>
              <option value="">All records</option>
              {allGroups.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </label>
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
      {/* Phones and tablets: one block per record with every figure on screen; wide screens: the table. */}
      <ul className="grid gap-3 text-sm md:grid-cols-2 md:gap-x-6 xl:hidden" data-testid="transfer-list">
        {rows.map((row) => (
          <li key={row.id} className="grid min-w-0 content-start gap-2 border-b border-slate-200 pb-3">
            <div className="flex items-start justify-between gap-3">
              <span className="min-w-0 font-semibold text-slate-900">{row.amountText}</span>
              <span className="shrink-0 text-xs text-slate-500">{row.day}</span>
            </div>
            <p className="min-w-0 text-xs text-slate-600">
              {row.links.length ? (view === "sent" ? "For " : "Paid with ") : ""}
              {linkText(row)}
              {row.links.length ? ` · rate ${row.rate}` : ""}
            </p>
            {joined(row.name, row.account, row.about) ? <p className="break-words text-xs text-slate-600">{joined(row.name, row.account, row.about)}</p> : null}
            {row.group ? <div className="min-w-0">{groupLink(row)}</div> : null}
            {row.actions}
          </li>
        ))}
        {!rows.length ? <li className="text-slate-600">No records match this filter.</li> : null}
      </ul>
      <div className="hidden overflow-x-auto xl:block">
        <table className="min-w-full text-sm">
          <thead>
            <tr className={HEAD}>
              <th className="px-2 py-2">Date</th>
              <th className="px-2 py-2 text-right">{view === "sent" ? "LKR sent" : "Received"}</th>
              <th className="px-2 py-2">{view === "sent" ? "Received for it" : "LKR sent for it"}</th>
              <th className="px-2 py-2 text-right">Rate</th>
              <th className="px-2 py-2">{view === "sent" ? "Recipient" : "Received from"}</th>
              <th className="px-2 py-2">Reference / note</th>
              <th className="px-2 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-b border-slate-200 align-top">
                <td className="whitespace-nowrap px-2 py-2">{row.day}</td>
                <td className="whitespace-nowrap px-2 py-2 text-right font-medium" data-sort={row.amount}>{row.amountText}</td>
                <td className="wrap-cell px-2 py-2">{linkText(row)}</td>
                <td className="whitespace-nowrap px-2 py-2 text-right">{row.rate}</td>
                <td className="px-2 py-2">
                  {row.name || (row.account ? "" : "-")}
                  {row.account ? <span className="block text-xs text-slate-500">{row.account}</span> : null}
                </td>
                <td className="wrap-cell px-2 py-2">
                  {row.about || (row.group ? "" : "-")} {groupLink(row)}
                </td>
                <td className="px-2 py-2">{row.actions}</td>
              </tr>
            ))}
            {!rows.length ? (
              <tr>
                <td colSpan={7} className="px-2 py-5 text-slate-600">
                  No records match this filter.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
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
          <TransferForm action={createMoneyRecord} slips={slipApi} today={today} lastRates={lastRates} groups={allGroups.map((row) => ({ id: row.id, label: `${row.name} (${dayOf(row.fromDate)} to ${dayOf(row.toDate)})` }))} />
        )}
      </Card>
      {view === "groups" ? groupsView : summary}
      {/* Again here, because the lists are a long way below the tabs at the top. */}
      {view === "groups" ? null : tabs}
      {view === "groups" ? null : recordsView}
      <Pagination page={page} pageSize={pageSize} total={count} query={{ ...keep, view, sort, ...(unlinkedOnly ? { links: "none" } : {}), ...(view !== "groups" ? { from, to } : byPeriod ? { from: searchParams.from ?? "", to: searchParams.to ?? "" } : {}) }} />
    </div>
  );
}
