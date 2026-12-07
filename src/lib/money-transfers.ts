// Money sent in Sri Lanka and received abroad: rules and calculations. Pure (no database, no imports), so the page,
// the dashboard, the form in the browser and the tests all share it. Days are "YYYY-MM-DD".

export const CURRENCIES = [
  { code: "JPY", name: "Japanese yen" },
  { code: "USD", name: "US dollar" },
  { code: "EUR", name: "Euro" },
  { code: "GBP", name: "British pound" },
  { code: "AUD", name: "Australian dollar" },
  { code: "AED", name: "UAE dirham" },
  { code: "CAD", name: "Canadian dollar" },
  { code: "CNY", name: "Chinese yuan" },
  { code: "INR", name: "Indian rupee" },
  { code: "KRW", name: "South Korean won" },
  { code: "KWD", name: "Kuwaiti dinar" },
  { code: "MYR", name: "Malaysian ringgit" },
  { code: "NZD", name: "New Zealand dollar" },
  { code: "QAR", name: "Qatari riyal" },
  { code: "SAR", name: "Saudi riyal" },
  { code: "SGD", name: "Singapore dollar" },
  { code: "THB", name: "Thai baht" },
] as const;

export const isCurrency = (code: string | undefined | null): code is string => CURRENCIES.some((currency) => currency.code === code);

/** The first five currencies own a chart color whatever is filtered; the rest share "Other". */
export const CHART_CURRENCIES: string[] = CURRENCIES.slice(0, 5).map((currency) => currency.code);

/** "Currency" of money sent that isn't linked to anything received yet. */
export const UNLINKED = "Not linked";

export type TransferRow = { day: string; currency: string; foreignAmount: number; lkrAmount: number };

// ---- Days -------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const toTime = (day: string) => Date.parse(`${day}T00:00:00Z`);
const fromTime = (time: number) => new Date(time).toISOString().slice(0, 10);

export function isDay(value: string | undefined | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = toTime(value);
  return Number.isFinite(time) && fromTime(time) === value;
}

/** Today in Sri Lanka, wherever the server runs (its own clock is usually UTC). */
export function sriLankaToday(now = new Date()): string {
  return fromTime(now.getTime() + 5.5 * 60 * 60 * 1000);
}

export const addDays = (day: string, days: number) => fromTime(toTime(day) + days * DAY_MS);
export const daysBetween = (from: string, to: string) => Math.round((toTime(to) - toTime(from)) / DAY_MS);

/** Same day of an earlier month, clamped to that month's last day (31 Mar - 1 → 28 Feb). */
export function addMonths(day: string, months: number): string {
  const [year, month, date] = day.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
  return fromTime(Date.UTC(year, month - 1 + months, Math.min(date, lastDay)));
}

/** Prisma range covering whole days, both ends included. */
export const dayRange = (from: string, to: string) => ({ gte: new Date(toTime(from)), lt: new Date(toTime(to) + DAY_MS) });

/** From/To of the page filter. Default: the last 90 days. Swapped dates are put in order. */
export function resolveRange(from: string | undefined, to: string | undefined, today: string): { from: string; to: string } {
  const end = isDay(to) ? to : isDay(from) && from > today ? from : today;
  const start = isDay(from) ? from : addDays(end, -89);
  return start <= end ? { from: start, to: end } : { from: end, to: start };
}

// ---- Form input -------------------------------------------------------------------------------

const MAX_AMOUNT = 1_000_000_000_000;

type Read = (name: string) => unknown;
type Parsed<T> = { ok: true; data: T } | { ok: false; error: string };
const textOf = (read: Read, name: string) => String(read(name) ?? "").trim();
const optionalOf = (read: Read, name: string, length = 200) => textOf(read, name).slice(0, length) || null;
/** Cents only, so what is saved is what is shown. */
const amountOf = (read: Read, name: string) => Math.round(Number(textOf(read, name)) * 100) / 100;
const isAmount = (amount: number) => amount >= 0.01 && amount <= MAX_AMOUNT;

export type SentInput = { sentDate: string; lkrAmount: number; recipientName: string | null; recipientAccount: string | null; reference: string | null; note: string | null };
export type ReceivedInput = { receivedDate: string; currency: string; foreignAmount: number; payerName: string | null; payerAccount: string | null; reference: string | null; note: string | null };
export type GroupInput = { name: string; fromDate: string; toDate: string; note: string | null };

export function parseSentInput(read: Read, today: string): Parsed<SentInput> {
  const data: SentInput = {
    sentDate: textOf(read, "sentDate"),
    lkrAmount: amountOf(read, "lkrAmount"),
    recipientName: optionalOf(read, "recipientName"),
    recipientAccount: optionalOf(read, "recipientAccount"),
    reference: optionalOf(read, "reference"),
    note: optionalOf(read, "note", 2000),
  };
  if (!isDay(data.sentDate)) return { ok: false, error: "Enter the date the money was sent." };
  if (data.sentDate > today) return { ok: false, error: "The sent date can't be in the future." };
  if (!isAmount(data.lkrAmount)) return { ok: false, error: "Enter the amount sent in LKR (greater than zero)." };
  return { ok: true, data };
}

export function parseReceivedInput(read: Read, today: string): Parsed<ReceivedInput> {
  const data: ReceivedInput = {
    receivedDate: textOf(read, "receivedDate"),
    currency: textOf(read, "currency"),
    foreignAmount: amountOf(read, "foreignAmount"),
    payerName: optionalOf(read, "payerName"),
    payerAccount: optionalOf(read, "payerAccount"),
    reference: optionalOf(read, "reference"),
    note: optionalOf(read, "note", 2000),
  };
  if (!isDay(data.receivedDate)) return { ok: false, error: "Enter the date the money was received." };
  if (data.receivedDate > today) return { ok: false, error: "The received date can't be in the future." };
  if (!isCurrency(data.currency)) return { ok: false, error: "Choose a currency." };
  if (!isAmount(data.foreignAmount)) return { ok: false, error: `Enter the ${data.currency} amount (greater than zero).` };
  return { ok: true, data };
}

export function parseGroupInput(read: Read): Parsed<GroupInput> {
  const data: GroupInput = { name: textOf(read, "name").slice(0, 120), fromDate: textOf(read, "fromDate"), toDate: textOf(read, "toDate"), note: optionalOf(read, "note", 2000) };
  if (!data.name) return { ok: false, error: "Give the group a name." };
  if (!isDay(data.fromDate) || !isDay(data.toDate)) return { ok: false, error: "Enter the group's first and last day." };
  if (data.fromDate > data.toDate) return { ok: false, error: "The group's last day is before its first day." };
  return { ok: true, data };
}

// ---- Links --------------------------------------------------------------------------------------

export type SentNode = { id: string; day: string; lkrAmount: number };
export type ReceivedNode = { id: string; day: string; currency: string; foreignAmount: number };
export type LinkedSet = { sentIds: string[]; receivedIds: string[]; currencies: string[]; row: TransferRow | null };

/**
 * Sent and received can be linked many-to-many, so one link has no rate of its own: what counts is
 * everything connected through links, taken once. Its rate is total LKR / total foreign, dated by the
 * last payment in it. `row` is null when the set mixes currencies, as no rate can be given then.
 */
export function linkedSets(links: { sent: SentNode; received: ReceivedNode }[]): LinkedSet[] {
  const sent = new Map<string, { node: SentNode; to: string[] }>();
  const received = new Map<string, { node: ReceivedNode; to: string[] }>();
  for (const link of links) {
    if (!sent.has(link.sent.id)) sent.set(link.sent.id, { node: link.sent, to: [] });
    if (!received.has(link.received.id)) received.set(link.received.id, { node: link.received, to: [] });
    sent.get(link.sent.id)!.to.push(link.received.id);
    received.get(link.received.id)!.to.push(link.sent.id);
  }
  const seen = new Set<string>();
  const sets: LinkedSet[] = [];
  for (const start of Array.from(sent.keys())) {
    if (seen.has(start)) continue;
    const sentIds = new Set([start]);
    const receivedIds = new Set<string>();
    // A Set visits entries added while iterating, so this walks everything connected.
    sentIds.forEach((id) => {
      seen.add(id);
      for (const other of sent.get(id)!.to) {
        if (receivedIds.has(other)) continue;
        receivedIds.add(other);
        for (const back of received.get(other)!.to) sentIds.add(back);
      }
    });
    const sents = Array.from(sentIds, (id) => sent.get(id)!.node);
    const receiveds = Array.from(receivedIds, (id) => received.get(id)!.node);
    const currencies = Array.from(new Set(receiveds.map((node) => node.currency))).sort();
    sets.push({
      sentIds: Array.from(sentIds),
      receivedIds: Array.from(receivedIds),
      currencies,
      row:
        currencies.length === 1
          ? {
              day: sents.reduce((last, node) => (node.day > last ? node.day : last), ""),
              currency: currencies[0],
              foreignAmount: receiveds.reduce((sum, node) => sum + node.foreignAmount, 0),
              lkrAmount: sents.reduce((sum, node) => sum + node.lkrAmount, 0),
            }
          : null,
    });
  }
  return sets;
}

export function totalsByCurrency(rows: { currency: string; foreignAmount: number }[]): { currency: string; total: number; count: number }[] {
  const totals = new Map<string, { currency: string; total: number; count: number }>();
  for (const row of rows) {
    const entry = totals.get(row.currency) ?? { currency: row.currency, total: 0, count: 0 };
    entry.total += row.foreignAmount;
    entry.count += 1;
    totals.set(row.currency, entry);
  }
  const order = CURRENCIES.map((currency) => currency.code as string);
  return Array.from(totals.values()).sort((a, b) => order.indexOf(a.currency) - order.indexOf(b.currency));
}

export type CurrencyLine = { currency: string; received: number; lkrSent: number; rate: number | null };
/**
 * One line per currency: what was received, the LKR sent for it, and the rate. `sent` comes from
 * chartRows, so there can also be an "Other" line (linked to several currencies) and an UNLINKED one.
 */
export function currencyLines(received: { currency: string; foreignAmount: number }[], sent: TransferRow[], rates: { currency: string; averageRate: number }[]): CurrencyLine[] {
  const lkr = new Map<string, number>();
  for (const row of sent) lkr.set(row.currency, (lkr.get(row.currency) ?? 0) + row.lkrAmount);
  const totals = new Map(totalsByCurrency(received).map((entry) => [entry.currency, entry.total]));
  return [...CURRENCIES.map((option) => option.code as string), "Other", UNLINKED]
    .filter((currency) => totals.has(currency) || lkr.has(currency))
    .map((currency) => ({ currency, received: totals.get(currency) ?? 0, lkrSent: lkr.get(currency) ?? 0, rate: rates.find((entry) => entry.currency === currency)?.averageRate ?? null }));
}

// ---- Groups -------------------------------------------------------------------------------------

export const GROUP_SORTS = [
  { value: "newest", label: "Period: newest first" },
  { value: "oldest", label: "Period: oldest first" },
  { value: "name", label: "Name: A to Z" },
  { value: "name-desc", label: "Name: Z to A" },
  { value: "sent", label: "LKR sent: highest first" },
  { value: "sent-asc", label: "LKR sent: lowest first" },
  { value: "received", label: "Received: highest first" },
  { value: "received-asc", label: "Received: lowest first" },
] as const;

export type GroupTotals = { name: string; from: string; to: string; lkrSent: number; received: { currency: string; total: number }[] };

/** Amounts in different currencies can't be compared, so "received" sorts by one of them. */
export function sortGroups<T extends GroupTotals>(groups: T[], sort: string, currency: string): T[] {
  const names = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  const newest = (a: T, b: T) => (a.from === b.from ? names.compare(a.name, b.name) : a.from < b.from ? 1 : -1);
  const received = (group: T) => group.received.find((entry) => entry.currency === currency)?.total ?? 0;
  const compare: Record<string, (a: T, b: T) => number> = {
    oldest: (a, b) => -newest(a, b),
    name: (a, b) => names.compare(a.name, b.name),
    "name-desc": (a, b) => names.compare(b.name, a.name),
    sent: (a, b) => b.lkrSent - a.lkrSent,
    "sent-asc": (a, b) => a.lkrSent - b.lkrSent,
    received: (a, b) => received(b) - received(a),
    "received-asc": (a, b) => received(a) - received(b),
  };
  return [...groups].sort((a, b) => compare[sort]?.(a, b) || newest(a, b));
}

// ---- Slips ------------------------------------------------------------------------------------

export const SLIP_FOLDER = "money-transfers";
export const MAX_SLIPS = 10;
export const MAX_SLIP_BYTES = 15 * 1024 * 1024;
/** Hosting rejects requests over ~4.5 MB, so only smaller files can go through the app server. */
export const DIRECT_SLIP_BYTES = 4 * 1024 * 1024;

const SLIP_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  pdf: "application/pdf",
};
export const SLIP_ACCEPT = Object.keys(SLIP_TYPES).map((extension) => `.${extension}`).join(",");

/** Decided by extension, never by what the browser claims, so a slip can't be stored as a web page. */
export const slipContentType = (fileName: string): string | null => SLIP_TYPES[fileName.toLowerCase().split(".").pop() ?? ""] ?? null;

export function slipError(fileName: string, size: number): string | null {
  if (!slipContentType(fileName)) return `${fileName}: only images and PDF files can be attached.`;
  if (!(size > 0)) return `${fileName} is empty.`;
  if (size > MAX_SLIP_BYTES) return `${fileName} is larger than 15 MB.`;
  return null;
}

/** True only for keys this feature created itself — never another record's file. */
export const isSlipKey = (key: string) => new RegExp(`^${SLIP_FOLDER}/[0-9a-f-]{36}-[a-zA-Z0-9._-]+$`).test(key) && slipContentType(key) !== null;

// ---- Charts and statistics ----------------------------------------------------------------------

const DAY_LABEL = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const MONTH_LABEL = new Intl.DateTimeFormat("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
export const dayLabel = (day: string) => DAY_LABEL.format(new Date(toTime(day)));

export type SentBucket = { key: string; label: string; total: number; count: number; [currency: string]: number | string };

/** LKR sent per day (up to 31 days), week (up to ~6 months) or month, including empty periods. */
export function bucketSent(rows: TransferRow[], from: string, to: string): { unit: "day" | "week" | "month"; buckets: SentBucket[] } {
  const span = daysBetween(from, to) + 1;
  const unit = span <= 31 ? "day" : span <= 184 ? "week" : "month";
  const keyOf = (day: string) => (unit === "month" ? day.slice(0, 7) : unit === "week" ? addDays(from, Math.floor(daysBetween(from, day) / 7) * 7) : day);
  const buckets = new Map<string, SentBucket>();
  for (let day = unit === "month" ? `${from.slice(0, 7)}-01` : from; day <= to; day = unit === "month" ? addMonths(day, 1) : addDays(day, unit === "week" ? 7 : 1)) {
    const label = unit === "month" ? MONTH_LABEL.format(new Date(toTime(day))) : unit === "week" ? `${dayLabel(day)} – ${dayLabel(addDays(day, 6) < to ? addDays(day, 6) : to)}` : dayLabel(day);
    buckets.set(keyOf(day), { key: keyOf(day), label, total: 0, count: 0 });
  }
  for (const row of rows) {
    const bucket = buckets.get(keyOf(row.day));
    if (!bucket) continue;
    const series = CHART_CURRENCIES.includes(row.currency) || row.currency === UNLINKED ? row.currency : "Other";
    bucket[series] = Number(bucket[series] ?? 0) + row.lkrAmount;
    bucket.total += row.lkrAmount;
    bucket.count += 1;
  }
  return { unit, buckets: Array.from(buckets.values()) };
}

export type RatePoint = { day: string; label: string; rate: number };
export type CurrencyStats = {
  currency: string;
  count: number;
  foreignTotal: number;
  lkrTotal: number;
  /** LKR per 1 unit, weighted by amount (total LKR ÷ total foreign). */
  averageRate: number;
  latestRate: number;
  lowRate: number;
  highRate: number;
  /** First → latest day, in percent. Null with a single day. */
  changePct: number | null;
  /** Typical (standard deviation) move between one transfer day and the next, in percent. Null under 3 days. */
  volatilityPct: number | null;
  points: RatePoint[];
};

/** Rate history and volatility per currency, biggest LKR total first. */
export function currencyStats(rows: TransferRow[]): CurrencyStats[] {
  const byCurrency = new Map<string, Map<string, { foreign: number; lkr: number; count: number }>>();
  for (const row of rows) {
    if (!(row.foreignAmount > 0)) continue;
    const days = byCurrency.get(row.currency) ?? new Map<string, { foreign: number; lkr: number; count: number }>();
    const entry = days.get(row.day) ?? { foreign: 0, lkr: 0, count: 0 };
    entry.foreign += row.foreignAmount;
    entry.lkr += row.lkrAmount;
    entry.count += 1;
    days.set(row.day, entry);
    byCurrency.set(row.currency, days);
  }
  return Array.from(byCurrency.entries())
    .map(([currency, days]) => {
      // One rate per day, so several transfers on one day don't look like market movement.
      const points = Array.from(days.entries())
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([day, entry]) => ({ day, label: dayLabel(day), rate: entry.lkr / entry.foreign }));
      const totals = Array.from(days.values()).reduce((sum, entry) => ({ foreign: sum.foreign + entry.foreign, lkr: sum.lkr + entry.lkr, count: sum.count + entry.count }), { foreign: 0, lkr: 0, count: 0 });
      const rates = points.map((point) => point.rate);
      const moves = rates.slice(1).map((rate, index) => (rate / rates[index] - 1) * 100);
      const mean = moves.reduce((sum, move) => sum + move, 0) / (moves.length || 1);
      const volatilityPct = moves.length >= 2 ? Math.sqrt(moves.reduce((sum, move) => sum + (move - mean) ** 2, 0) / (moves.length - 1)) : null;
      return {
        currency,
        count: totals.count,
        foreignTotal: totals.foreign,
        lkrTotal: totals.lkr,
        averageRate: totals.lkr / totals.foreign,
        latestRate: rates[rates.length - 1],
        lowRate: rates.reduce((low, rate) => Math.min(low, rate), Infinity),
        highRate: rates.reduce((high, rate) => Math.max(high, rate), 0),
        changePct: rates.length > 1 ? (rates[rates.length - 1] / rates[0] - 1) * 100 : null,
        volatilityPct,
        points,
      };
    })
    .sort((a, b) => b.lkrTotal - a.lkrTotal);
}

export function formatForeign(amount: number, currency: string): string {
  const whole = currency === "JPY" || currency === "KRW";
  return `${currency} ${amount.toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** Small rates (yen ≈ 2) need more decimals than big ones (dollar ≈ 300). */
export const formatRate = (rate: number) => rate.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: rate < 20 ? 4 : 2 });
