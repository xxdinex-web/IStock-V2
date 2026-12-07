"use client";

import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { EXPENSE_OTHER_COLOR, EXPENSE_SERIES_COLORS } from "@/lib/chart-colors";
import { formatCompact, formatMoney } from "@/lib/currency";
import { CHART_CURRENCIES, dayLabel, formatRate, UNLINKED, type CurrencyStats, type SentBucket } from "@/lib/money-transfers";

// Color belongs to the currency, not its rank: yen stays blue whatever is filtered.
const colorOf = (currency: string) => currency === UNLINKED ? "#cbd5e1" : EXPENSE_SERIES_COLORS[CHART_CURRENCIES.indexOf(currency)] ?? EXPENSE_OTHER_COLOR;
const TICK = { fill: "#898781", fontSize: 11 };
const GRID = "rgba(148,163,184,0.25)";

/** LKR sent per day/week/month, split by the currency received for it. */
export function SentChart({ buckets }: { buckets: SentBucket[] }) {
  const series = [...CHART_CURRENCIES, "Other", UNLINKED].filter((currency) => buckets.some((bucket) => Number(bucket[currency] ?? 0) > 0));
  if (!series.length) return <p className="py-10 text-center text-sm text-slate-500">No money sent in this period.</p>;
  return (
    <div>
      <div className="h-64 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={buckets} margin={{ top: 8, right: 4, left: -8, bottom: 0 }} barCategoryGap="25%">
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="label" tick={TICK} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
            <YAxis tick={TICK} axisLine={false} tickLine={false} width={52} tickFormatter={formatCompact} />
            <Tooltip
              cursor={{ fill: "rgba(148,163,184,0.15)" }}
              content={({ active, payload }) => {
                const bucket = payload?.[0]?.payload as SentBucket | undefined;
                if (!active || !bucket) return null;
                return (
                  <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 shadow-lg">
                    <p className="font-semibold">{bucket.label}</p>
                    <p className="mb-1">{formatMoney(bucket.total)} · {bucket.count} payment{bucket.count === 1 ? "" : "s"}</p>
                    {series.filter((currency) => Number(bucket[currency] ?? 0) > 0).map((currency) => (
                      <p key={currency} className="flex items-center justify-between gap-4">
                        <span className="flex items-center gap-1.5"><span className="inline-block size-2 rounded-sm" style={{ background: colorOf(currency) }} />{currency}</span>
                        <span>{formatMoney(bucket[currency])}</span>
                      </p>
                    ))}
                  </div>
                );
              }}
            />
            {series.map((currency, index) => (
              <Bar key={currency} dataKey={currency} stackId="sent" fill={colorOf(currency)} maxBarSize={32} radius={index === series.length - 1 ? [4, 4, 0, 0] : 0} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600" aria-label="Legend">
        {series.map((currency) => (
          <li key={currency} className="flex items-center gap-1.5">
            <span className="inline-block size-2.5 rounded-sm" style={{ background: colorOf(currency) }} />
            {currency}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Rate per transfer day for one currency, with the period's average. One chart per currency: their scales differ 100-fold. */
export function RateChart({ stats }: { stats: CurrencyStats }) {
  // Real time scale: a two-week gap between transfers looks like two weeks.
  const points = stats.points.map((point) => ({ ...point, time: Date.parse(point.day) }));
  return (
    <div className="h-48 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 8, right: 12, left: -4, bottom: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="time" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={(time) => dayLabel(new Date(Number(time)).toISOString().slice(0, 10))} tick={TICK} axisLine={false} tickLine={false} minTickGap={24} />
          <YAxis domain={["auto", "auto"]} tick={TICK} axisLine={false} tickLine={false} width={56} tickFormatter={(value) => formatRate(Number(value))} />
          <ReferenceLine y={stats.averageRate} stroke="#898781" strokeDasharray="4 4" ifOverflow="extendDomain" />
          <Tooltip
            cursor={{ stroke: "#898781", strokeWidth: 1 }}
            content={({ active, payload }) => {
              const point = payload?.[0]?.payload as (typeof points)[number] | undefined;
              if (!active || !point) return null;
              return (
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 shadow-lg">
                  <p className="font-semibold">{point.day}</p>
                  <p>1 {stats.currency} = LKR {formatRate(point.rate)}</p>
                </div>
              );
            }}
          />
          <Line type="linear" dataKey="rate" stroke={colorOf(stats.currency)} strokeWidth={2} dot={points.length <= 31 ? { r: 4, fill: colorOf(stats.currency), strokeWidth: 0 } : false} activeDot={{ r: 5 }} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
