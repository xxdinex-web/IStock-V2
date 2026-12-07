// Money sent: input rules, date ranges (Sri Lanka days), chart buckets, rates and volatility.
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tsImport } from "tsx/esm/api";

const money = await tsImport("../../src/lib/money-transfers.ts", import.meta.url);
const TODAY = "2026-12-07";
const row = (day, currency, foreignAmount, lkrAmount) => ({ day, currency, foreignAmount, lkrAmount });
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message ?? ""} expected ${expected}, got ${actual}`);

const valid = { sentDate: TODAY, currency: "JPY", foreignAmount: "100000", lkrAmount: "205000.50", recipientName: "  Nimal ", note: "" };
const parse = (changes = {}) => money.parseTransferInput((name) => ({ ...valid, ...changes })[name], TODAY);

test("a valid transfer is read and trimmed", () => {
  const result = parse();
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { sentDate: TODAY, currency: "JPY", foreignAmount: 100000, lkrAmount: 205000.5, recipientName: "Nimal", recipientAccount: null, reference: null, note: null });
});

test("bad amounts, dates and currencies are refused", () => {
  for (const bad of ["", "0", "-5", "abc", "Infinity", "NaN", "1e15"]) {
    assert.equal(parse({ foreignAmount: bad }).ok, false, `foreign ${bad}`);
    assert.equal(parse({ lkrAmount: bad }).ok, false, `lkr ${bad}`);
  }
  for (const bad of ["", "2026-02-30", "07/12/2026", "2026-12-08"]) assert.equal(parse({ sentDate: bad }).ok, false, `date ${bad}`);
  for (const bad of ["", "LKR", "jpy", "XXX"]) assert.equal(parse({ currency: bad }).ok, false, `currency ${bad}`);
});

test("today follows Sri Lanka time, not the server's UTC clock", () => {
  assert.equal(money.sriLankaToday(new Date("2026-12-06T18:29:00Z")), "2026-12-06");
  assert.equal(money.sriLankaToday(new Date("2026-12-06T18:30:00Z")), "2026-12-07");
});

test("month steps clamp to the end of shorter months", () => {
  assert.equal(money.addMonths("2026-03-31", -1), "2026-02-28");
  assert.equal(money.addMonths("2026-01-15", -1), "2025-12-15");
  assert.equal(money.addMonths("2026-12-01", 1), "2027-01-01");
});

test("the date filter defaults to 90 days, orders swapped dates and ignores nonsense", () => {
  assert.deepEqual(money.resolveRange(undefined, undefined, TODAY), { from: "2026-09-09", to: TODAY });
  assert.deepEqual(money.resolveRange("2026-12-05", "2026-12-01", TODAY), { from: "2026-12-01", to: "2026-12-05" });
  assert.deepEqual(money.resolveRange("x", "y", TODAY), { from: "2026-09-09", to: TODAY });
});

test("a date range includes both end days completely", () => {
  const range = money.dayRange("2026-12-01", "2026-12-05");
  assert.equal(range.gte.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(range.lt.toISOString(), "2026-12-06T00:00:00.000Z");
});

test("chart buckets: day, week or month; empty ones included; nothing lost", () => {
  for (const [from, unit, count] of [["2026-12-01", "day", 7], ["2026-11-01", "week", 6], ["2026-01-15", "month", 12]]) {
    const rows = [row(from, "JPY", 1000, 2000), row(TODAY, "USD", 10, 3000), row(TODAY, "THB", 10, 90)];
    const result = money.bucketSent(rows, from, TODAY);
    assert.equal(result.unit, unit);
    assert.equal(result.buckets.length, count, unit);
    assert.equal(result.buckets.reduce((sum, bucket) => sum + bucket.total, 0), 5090, unit);
    assert.equal(result.buckets[0].JPY, 2000);
    assert.equal(result.buckets.at(-1).Other, 90, "currencies without their own color are grouped");
  }
});

test("rates: weighted average, several transfers on a day are one rate, input order is irrelevant", () => {
  const [jpy] = money.currencyStats([row("2026-12-03", "JPY", 100, 220), row("2026-12-01", "JPY", 100, 200), row("2026-12-01", "JPY", 300, 640)]);
  assert.equal(jpy.points.length, 2);
  near(jpy.points[0].rate, 2.1);
  near(jpy.averageRate, 1060 / 500);
  near(jpy.latestRate, 2.2);
  near(jpy.changePct, (2.2 / 2.1 - 1) * 100);
  assert.equal(jpy.volatilityPct, null, "two days are not enough for volatility");
});

test("volatility is the standard deviation of day-to-day moves", () => {
  // Moves: +10%, -10% → mean 0, sample standard deviation sqrt(200).
  const [usd] = money.currencyStats([row("2026-12-01", "USD", 1, 300), row("2026-12-02", "USD", 1, 330), row("2026-12-03", "USD", 1, 297)]);
  near(usd.volatilityPct, Math.sqrt(200));
  const [flat] = money.currencyStats(["2026-12-01", "2026-12-02", "2026-12-03"].map((day) => row(day, "USD", 2, 600)));
  near(flat.volatilityPct, 0);
});

test("currencies are never mixed into one rate, biggest LKR total first", () => {
  const stats = money.currencyStats([row(TODAY, "JPY", 1000, 2000), row(TODAY, "USD", 100, 30000)]);
  assert.deepEqual(stats.map((entry) => [entry.currency, entry.averageRate]), [["USD", 300], ["JPY", 2]]);
  assert.deepEqual(money.currencyStats([]), []);
});

test("slips: only images and PDFs of a sane size", () => {
  assert.equal(money.slipError("Slip.JPG", 1000), null);
  assert.equal(money.slipError("bank.pdf", 1000), null);
  for (const [name, size] of [["page.html", 10], ["x.svg", 10], ["noextension", 10], ["a.pdf", 0], ["a.pdf", 16 * 1024 * 1024]]) assert.ok(money.slipError(name, size), name);
});

test("slip keys: only files this feature stored can be attached", () => {
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  assert.equal(money.isSlipKey(`money-transfers/${id}-slip.jpg`), true);
  for (const key of [`backups/exports/${id}-x.pdf`, `money-transfers/../backups/${id}-x.pdf`, `money-transfers/${id}-x.html`, "https://example.com/a.jpg", ""]) assert.equal(money.isSlipKey(key), false, key);
});

test("every server action checks the login itself", () => {
  const source = readFileSync("src/lib/money-transfer-actions.ts", "utf8");
  const actions = source.split(/^export async function /m).slice(1);
  assert.equal(actions.length, 7);
  for (const action of actions) assert.match(action.split("\n").slice(0, 4).join("\n"), /await currentUser\(\)/, action.split("(")[0]);
});

test("transfers and slips are part of backups and the Recycle Bin clean-up", () => {
  const backup = readFileSync("src/lib/backup.ts", "utf8");
  assert.match(backup, /"moneyTransfer",\s+"moneyTransferSlip",/);
  assert.match(backup, /backup\.data\.moneyTransferSlip \?\? \[\]\) add\(row\.fileUrl\)/);
  assert.match(readFileSync("src/lib/purge.ts", "utf8"), /prisma\.moneyTransfer\.delete/);
});

test("the migration only adds tables (safe on the live database)", () => {
  const sql = readFileSync("prisma/migrations/20261207000000_add_money_transfers/migration.sql", "utf8");
  assert.doesNotMatch(sql, /\b(DROP|TRUNCATE|DELETE FROM|UPDATE "|RENAME)\b/);
  for (const [, table] of sql.matchAll(/ALTER TABLE (?:public\.)?"(\w+)"/g)) assert.match(table, /^MoneyTransfer/);
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) ?? []).length, 2);
});
