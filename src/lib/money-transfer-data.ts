import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { addDays, addMonths, bucketSent, currencyStats, dayRange, linkedSets, sriLankaToday, UNLINKED, type LinkedSet, type ReceivedNode, type SentNode, type TransferRow } from "@/lib/money-transfers";

/**
 * The app is deployed separately from database migrations. Until the money tables exist,
 * pages that merely include this feature (dashboard, recycle bin, backup) must keep working, so a
 * "table doesn't exist" error becomes `fallback`. Every other error still surfaces.
 */
export async function ifMoneyTables<T, F>(query: Promise<T>, fallback: F): Promise<T | F> {
  try {
    return await query;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2021") return fallback;
    throw error;
  }
}

const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const SENT = { id: true, sentDate: true, lkrAmount: true } as const;
const RECEIVED = { id: true, receivedDate: true, currency: true, foreignAmount: true } as const;
const sentNode = (row: { id: string; sentDate: Date; lkrAmount: unknown }): SentNode => ({ id: row.id, day: dayOf(row.sentDate), lkrAmount: Number(row.lkrAmount) });
const receivedNode = (row: { id: string; receivedDate: Date; currency: string; foreignAmount: unknown }): ReceivedNode => ({ id: row.id, day: dayOf(row.receivedDate), currency: row.currency, foreignAmount: Number(row.foreignAmount) });

/** Everything linked, as connected sets. Read whole: a set can reach outside any period or filter. */
export async function loadLinkedSets(): Promise<LinkedSet[]> {
  const links = await prisma.moneyLink.findMany({ where: { sent: { deletedAt: null }, received: { deletedAt: null } }, select: { sent: { select: SENT }, received: { select: RECEIVED } } });
  return linkedSets(links.map((link) => ({ sent: sentNode(link.sent), received: receivedNode(link.received) })));
}

export async function loadSentNodes(where: Prisma.MoneySentWhereInput): Promise<SentNode[]> {
  return (await prisma.moneySent.findMany({ where: { ...where, deletedAt: null }, orderBy: { sentDate: "asc" }, select: SENT })).map(sentNode);
}

export async function loadReceivedNodes(where: Prisma.MoneyReceivedWhereInput): Promise<ReceivedNode[]> {
  return (await prisma.moneyReceived.findMany({ where: { ...where, deletedAt: null }, orderBy: { receivedDate: "asc" }, select: RECEIVED })).map(receivedNode);
}

/** Money sent as chart rows, each under the currency it was linked to. */
export function chartRows(sent: SentNode[], sets: LinkedSet[]): TransferRow[] {
  const currencyOf = new Map(sets.flatMap((set) => set.sentIds.map((id) => [id, set.currencies.length === 1 ? set.currencies[0] : "Other"] as const)));
  return sent.map((row) => ({ day: row.day, currency: currencyOf.get(row.id) ?? UNLINKED, foreignAmount: 0, lkrAmount: row.lkrAmount }));
}

const total = (rows: { lkrAmount: number }[]) => rows.reduce((sum, row) => sum + row.lkrAmount, 0);

/** Dashboard tiles and panel. Null until the tables exist. */
export async function getMoneyInsights() {
  const today = sriLankaToday();
  const monthStart = `${today.slice(0, 7)}-01`;
  const lastMonthStart = addMonths(monthStart, -1);
  const last30Start = addDays(today, -29);
  const range = dayRange(lastMonthStart < last30Start ? lastMonthStart : last30Start, today);
  const loaded = await ifMoneyTables(Promise.all([loadSentNodes({ sentDate: range }), loadReceivedNodes({ receivedDate: range }), loadLinkedSets()]), null);
  if (!loaded) return null;
  const [sent, received, sets] = loaded;
  const thisMonth = (row: { day: string }) => row.day >= monthStart;
  const sameDaysLastMonth = (row: { day: string }) => row.day >= lastMonthStart && row.day <= addMonths(today, -1);
  const change = (now: number, before: number) => (before > 0 ? (now / before - 1) * 100 : null);

  const rows = chartRows(sent, sets);
  const sentNow = rows.filter(thisMonth);
  const last30 = rows.filter((row) => row.day >= last30Start);
  return {
    monthStart,
    today,
    monthTotal: total(sentNow),
    monthCount: sentNow.length,
    monthChange: change(total(sentNow), total(rows.filter(sameDaysLastMonth))),
    last30Total: total(last30),
    buckets: bucketSent(last30, last30Start, today).buckets,
    currencies: currencyStats(sets.flatMap((set) => (set.row && set.row.day >= last30Start && set.row.day <= today ? [set.row] : []))),
    /** This month in one currency: what came in, and the LKR sent for it. */
    monthReceived(currency: string) {
      const own = received.filter((row) => row.currency === currency);
      const sum = (list: ReceivedNode[]) => list.reduce((amount, row) => amount + row.foreignAmount, 0);
      const now = own.filter(thisMonth);
      return { total: sum(now), count: now.length, change: change(sum(now), sum(own.filter(sameDaysLastMonth))), lkrSent: total(sentNow.filter((row) => row.currency === currency)) };
    },
  };
}
