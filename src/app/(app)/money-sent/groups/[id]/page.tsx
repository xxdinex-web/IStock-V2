import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { currentUser, requireUser } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { formatMoney } from "@/lib/currency";
import { chartRows, ifMoneyTables, loadLinkedSets, loadReceivedNodes, loadSentNodes } from "@/lib/money-transfer-data";
import { bucketSent, currencyLines, currencyStats, formatForeign, formatRate, totalsByCurrency, UNLINKED } from "@/lib/money-transfers";
import { parsePage, parsePageSize } from "@/lib/pagination";
import { Card } from "@/components/ui/card";
import { InfoHelp } from "@/components/ui/info-help";
import { LayoutSwitch } from "@/components/ui/layout-switch";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { StatCard } from "@/components/ui/stat-card";
import { SentChart } from "@/components/money-sent/charts";
import { dayOf, groupUrl, HEAD, moneyRecords, RecordsList } from "@/components/money-sent/records";

const GROUPS = "/money-sent?view=groups";
const LINE_NAMES: Record<string, string> = { Other: "Linked to several currencies", [UNLINKED]: "Not linked yet" };
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export default async function MoneyGroupPage({ params, searchParams }: { params: { id: string }; searchParams: { view?: string; layout?: string; page?: string; pageSize?: string } }) {
  await requireUser();
  const group = await ifMoneyTables(prisma.moneyGroup.findFirst({ where: { id: params.id, deletedAt: null } }), null);
  if (!group) notFound();

  const view = searchParams.view === "received" ? "received" : "sent";
  const list = searchParams.layout !== "grid";
  const page = parsePage(searchParams.page);
  const pageSize = parsePageSize(searchParams.pageSize);
  const paging = { skip: (page - 1) * pageSize, take: pageSize };
  const where = { groupId: group.id, deletedAt: null };
  const [user, sets, sent, received] = await Promise.all([currentUser(), loadLinkedSets(), loadSentNodes(where), loadReceivedNodes(where)]);
  const { listSent, listReceived, groupActions } = moneyRecords(user?.username, sets);
  const rows = await (view === "sent" ? listSent(where, "newest", paging) : listReceived(where, "newest", paging));

  const url = (key: "sent" | "received", asList: boolean, more = "") => `${groupUrl(group.id, key)}${asList ? "" : "&layout=grid"}${more}`;
  const from = dayOf(group.fromDate);
  const to = dayOf(group.toDate);
  const members = new Set([...sent, ...received].map((row) => row.id));
  const touching = sets.filter((set) => [...set.sentIds, ...set.receivedIds].some((id) => members.has(id)));
  const linked = new Set(touching.flatMap((set) => [...set.sentIds, ...set.receivedIds]));
  const openSent = sent.filter((row) => !linked.has(row.id)).length;
  const openReceived = received.filter((row) => !linked.has(row.id)).length;
  const sentByCurrency = chartRows(sent, sets);
  const lines = currencyLines(received, sentByCurrency, currencyStats(touching.flatMap((set) => (set.row ? [set.row] : []))));
  const { unit, buckets } = bucketSent(sentByCurrency, from, to);

  return (
    <div>
      <PageHeader title={group.name} subtitle={`Money group · ${from} to ${to}`} />
      {group.note ? <p className="-mt-2 mb-4 whitespace-pre-line break-words text-sm text-slate-700">{group.note}</p> : null}
      <div className="mb-4 flex flex-wrap gap-1.5">
        <Link href={GROUPS} className="btn btn-xs btn-secondary">
          <ArrowLeft /> All groups
        </Link>
        {groupActions({ id: group.id, name: group.name, note: group.note, from, to, sentCount: sent.length, receivedCount: received.length }, GROUPS)}
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="group-totals">
        <StatCard label="LKR sent" value={formatMoney(sent.reduce((sum, row) => sum + row.lkrAmount, 0))} helper={plural(sent.length, "payment")} />
        {totalsByCurrency(received).map((entry) => (
          <StatCard key={entry.currency} label={`${entry.currency} received`} value={formatForeign(entry.total, entry.currency)} helper={plural(entry.count, "receipt")} />
        ))}
        {!received.length ? <StatCard label="Received" value="—" helper="Nothing received yet" /> : null}
        <StatCard
          label="Not linked yet"
          value={String(openSent + openReceived)}
          helper={openSent + openReceived ? `${openSent} sent · ${openReceived} received. Not in the rates until linked` : "Nothing left to link"}
          attention={openSent + openReceived > 0}
        />
      </div>

      {lines.length ? (
        <Card className="mb-4">
          <h2 className="mb-3 flex items-center gap-1.5 text-lg font-semibold">
            By currency
            <InfoHelp size="sm" title="By currency">
              Each currency has its own total; they are never added together. LKR sent counts for the currency it is linked to. A payment linked to several currencies has no single rate, so it has its own line. The rate uses everything linked
              together, also records outside this group, so it can differ from dividing the two totals shown here.
            </InfoHelp>
          </h2>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm" data-testid="group-currencies">
              <thead>
                <tr className={HEAD}>
                  <th className="px-2 py-2">Currency</th>
                  <th className="px-2 py-2 text-right">Received</th>
                  <th className="px-2 py-2 text-right">LKR sent for it</th>
                  <th className="px-2 py-2 text-right">Average rate</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={line.currency} className="border-b border-slate-100 text-right">
                    <td className="px-2 py-2 text-left font-medium">{LINE_NAMES[line.currency] ?? line.currency}</td>
                    <td className="whitespace-nowrap px-2 py-2" data-sort={line.received}>{line.received ? formatForeign(line.received, line.currency) : "—"}</td>
                    <td className="whitespace-nowrap px-2 py-2" data-sort={line.lkrSent}>{line.lkrSent ? formatMoney(line.lkrSent) : "—"}</td>
                    <td className="whitespace-nowrap px-2 py-2" data-sort={line.rate ?? 0}>{line.rate === null ? "—" : formatRate(line.rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {sent.length ? (
        <Card className="mb-4">
          <h2 className="mb-3 text-lg font-semibold">LKR sent per {unit}</h2>
          <SentChart buckets={buckets} />
        </Card>
      ) : null}

      <nav className="mb-4 flex flex-wrap gap-1.5" aria-label="Lists">
        {(["sent", "received"] as const).map((key) => (
          <Link key={key} scroll={false} href={url(key, list)} aria-current={view === key ? "page" : undefined} className={`btn btn-md ${view === key ? "btn-primary" : "btn-secondary"}`}>
            {key === "sent" ? `Sent (${sent.length})` : `Received (${received.length})`}
          </Link>
        ))}
      </nav>
      <Card>
        <LayoutSwitch list={list} listHref={url(view, true, `&page=${page}&pageSize=${pageSize}`)} gridHref={url(view, false, `&page=${page}&pageSize=${pageSize}`)} />
        <RecordsList list={list} kind={view} rows={rows} showGroup={false} empty={`No money ${view} in this group yet. Press Choose ${view} above to add some.`} />
      </Card>
      <Pagination page={page} pageSize={pageSize} total={view === "sent" ? sent.length : received.length} query={{ view, ...(list ? {} : { layout: "grid" }) }} />
    </div>
  );
}
