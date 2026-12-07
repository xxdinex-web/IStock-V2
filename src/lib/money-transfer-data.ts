import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { addDays, addMonths, bucketSent, currencyStats, dayRange, sriLankaToday, type TransferRow } from "@/lib/money-transfers";

/**
 * The app is deployed separately from database migrations. Until the MoneyTransfer tables exist,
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

export async function loadTransferRows(where: Prisma.MoneyTransferWhereInput): Promise<TransferRow[]> {
  const rows = await prisma.moneyTransfer.findMany({ where: { ...where, deletedAt: null }, orderBy: { sentDate: "asc" }, select: { sentDate: true, currency: true, foreignAmount: true, lkrAmount: true } });
  return rows.map((row) => ({ day: row.sentDate.toISOString().slice(0, 10), currency: row.currency, foreignAmount: Number(row.foreignAmount), lkrAmount: Number(row.lkrAmount) }));
}

const sum = (rows: TransferRow[]) => rows.reduce((total, row) => total + row.lkrAmount, 0);

/** Dashboard tile and panel. Null until the tables exist. */
export async function getMoneySentInsights() {
  const today = sriLankaToday();
  const monthStart = `${today.slice(0, 7)}-01`;
  const lastMonthStart = addMonths(monthStart, -1);
  const last30Start = addDays(today, -29);
  const rows = await ifMoneyTables(loadTransferRows({ sentDate: dayRange(lastMonthStart < last30Start ? lastMonthStart : last30Start, today) }), null);
  if (!rows) return null;
  const thisMonth = rows.filter((row) => row.day >= monthStart);
  const lastMonthTotal = sum(rows.filter((row) => row.day >= lastMonthStart && row.day <= addMonths(today, -1)));
  const last30 = rows.filter((row) => row.day >= last30Start);
  return {
    monthTotal: sum(thisMonth),
    monthCount: thisMonth.length,
    monthChange: lastMonthTotal > 0 ? (sum(thisMonth) / lastMonthTotal - 1) * 100 : null,
    last30Total: sum(last30),
    buckets: bucketSent(last30, last30Start, today).buckets,
    currencies: currencyStats(last30),
  };
}
