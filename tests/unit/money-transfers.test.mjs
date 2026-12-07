// Money sent and received: input rules, links, groups, date ranges (Sri Lanka days), charts, rates.
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tsImport } from "tsx/esm/api";

const money = await tsImport("../../src/lib/money-transfers.ts", import.meta.url);
const TODAY = "2026-12-07";
const row = (day, currency, foreignAmount, lkrAmount) => ({ day, currency, foreignAmount, lkrAmount });
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message ?? ""} expected ${expected}, got ${actual}`);

const sentForm = { sentDate: TODAY, lkrAmount: "205000.50", recipientName: "  Nimal ", note: "" };
const receivedForm = { receivedDate: TODAY, currency: "JPY", foreignAmount: "100000", payerName: "Sato" };
const groupForm = { name: " December yen ", fromDate: "2026-12-01", toDate: "2026-12-31" };
const read = (form) => (name) => form[name];
const parseSent = (changes = {}) => money.parseSentInput(read({ ...sentForm, ...changes }), TODAY);
const parseReceived = (changes = {}) => money.parseReceivedInput(read({ ...receivedForm, ...changes }), TODAY);
const parseGroup = (changes = {}) => money.parseGroupInput(read({ ...groupForm, ...changes }));

test("valid records are read and trimmed", () => {
  assert.deepEqual(parseSent().data, { sentDate: TODAY, lkrAmount: 205000.5, recipientName: "Nimal", recipientAccount: null, reference: null, note: null });
  assert.deepEqual(parseReceived().data, { receivedDate: TODAY, currency: "JPY", foreignAmount: 100000, payerName: "Sato", payerAccount: null, reference: null, note: null });
  assert.deepEqual(parseGroup().data, { name: "December yen", fromDate: "2026-12-01", toDate: "2026-12-31", note: null });
});

test("bad amounts, dates, currencies and groups are refused", () => {
  for (const bad of ["", "0", "-5", "abc", "Infinity", "NaN", "1e15", "0.001"]) {
    assert.equal(parseReceived({ foreignAmount: bad }).ok, false, `foreign ${bad}`);
    assert.equal(parseSent({ lkrAmount: bad }).ok, false, `lkr ${bad}`);
  }
  for (const bad of ["", "2026-02-30", "07/12/2026", "2026-12-08"]) {
    assert.equal(parseSent({ sentDate: bad }).ok, false, `date ${bad}`);
    assert.equal(parseReceived({ receivedDate: bad }).ok, false, `date ${bad}`);
  }
  for (const bad of ["", "LKR", "jpy", "XXX"]) assert.equal(parseReceived({ currency: bad }).ok, false, `currency ${bad}`);
  for (const bad of [{ name: " " }, { fromDate: "" }, { toDate: "x" }, { fromDate: "2027-01-01" }]) assert.equal(parseGroup(bad).ok, false, JSON.stringify(bad));
});

const s = (id, day, lkrAmount) => ({ id, day, lkrAmount });
const r = (id, currency, foreignAmount, day = TODAY) => ({ id, day, currency, foreignAmount });

test("many-to-many links: each amount counts once, whatever the number of links", () => {
  const [s1, s2] = [s("s1", "2026-12-01", 1000), s("s2", "2026-12-05", 3000)];
  const [r1, r2] = [r("r1", "JPY", 500), r("r2", "JPY", 1500)];
  // Every sent linked to every received.
  const sets = money.linkedSets([s1, s2].flatMap((sent) => [r1, r2].map((received) => ({ sent, received }))));
  assert.equal(sets.length, 1);
  assert.deepEqual(sets[0].row, { day: "2026-12-05", currency: "JPY", foreignAmount: 2000, lkrAmount: 4000 });
});

test("links: chains are one set, separate pairs stay apart, mixed currencies have no rate", () => {
  const chain = money.linkedSets([
    { sent: s("a", TODAY, 10), received: r("x", "JPY", 5) },
    { sent: s("b", TODAY, 20), received: r("x", "JPY", 5) },
    { sent: s("b", TODAY, 20), received: r("y", "JPY", 10) },
    { sent: s("c", TODAY, 300), received: r("z", "USD", 1) },
  ]);
  assert.deepEqual(chain.map((set) => [set.sentIds.sort(), set.receivedIds.sort()]), [[["a", "b"], ["x", "y"]], [["c"], ["z"]]]);
  const [mixed] = money.linkedSets([{ sent: s("a", TODAY, 10), received: r("x", "JPY", 5) }, { sent: s("a", TODAY, 10), received: r("y", "USD", 5) }]);
  assert.equal(mixed.row, null);
  assert.deepEqual(mixed.currencies, ["JPY", "USD"]);
  assert.deepEqual(money.linkedSets([]), []);
});

test("received totals are per currency, yen first", () => {
  assert.deepEqual(money.totalsByCurrency([r("1", "USD", 5), r("2", "JPY", 10), r("3", "JPY", 1)]), [{ currency: "JPY", total: 11, count: 2 }, { currency: "USD", total: 5, count: 1 }]);
});

test("a group with several currencies is totalled per currency, never added together", () => {
  const sent = (currency, lkrAmount) => ({ day: "2026-12-01", currency, foreignAmount: 0, lkrAmount });
  const lines = money.currencyLines(
    [{ currency: "USD", foreignAmount: 50 }, { currency: "JPY", foreignAmount: 5000 }, { currency: "JPY", foreignAmount: 1000 }],
    [sent(money.UNLINKED, 7), sent("Other", 900), sent("JPY", 10000), sent("JPY", 2000)],
    [{ currency: "JPY", averageRate: 2 }]
  );
  assert.deepEqual(lines, [
    { currency: "JPY", received: 6000, lkrSent: 12000, rate: 2 },
    { currency: "USD", received: 50, lkrSent: 0, rate: null },
    { currency: "Other", received: 0, lkrSent: 900, rate: null },
    { currency: money.UNLINKED, received: 0, lkrSent: 7, rate: null },
  ]);
});

test("groups are ordered by name, period or amount", () => {
  const group = (name, from, lkrSent, jpy) => ({ name, from, to: from, lkrSent, received: jpy ? [{ currency: "JPY", total: jpy }] : [{ currency: "USD", total: 9999 }] });
  const groups = [group("Trip 10", "2026-01-01", 5, 100), group("trip 2", "2026-03-01", 50, 0), group("Alpha", "2026-02-01", 20, 300)];
  const order = (sort) => money.sortGroups(groups, sort, "JPY").map((entry) => entry.name);
  assert.deepEqual(order("newest"), ["trip 2", "Alpha", "Trip 10"]);
  assert.deepEqual(order("oldest"), ["Trip 10", "Alpha", "trip 2"]);
  assert.deepEqual(order("name"), ["Alpha", "trip 2", "Trip 10"]);
  assert.deepEqual(order("sent"), ["trip 2", "Alpha", "Trip 10"]);
  assert.deepEqual(order("received"), ["Alpha", "Trip 10", "trip 2"], "only the chosen currency is compared");
  for (const { value } of money.GROUP_SORTS) assert.equal(order(value).length, 3, value);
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
  assert.equal(actions.length, 11);
  for (const action of actions) assert.match(action.split("\n").slice(0, 4).join("\n"), /await currentUser\(\)/, action.split("(")[0]);
});

test("creating a group from the record form keeps what was typed there", () => {
  const source = readFileSync("src/lib/money-transfer-actions.ts", "utf8");
  assert.doesNotMatch(source.split("export async function createMoneyGroup(")[1].split(/^export async function /m)[0], /^\s*(refresh|revalidatePath)\(/m);
  assert.match(readFileSync("src/components/money-sent/group-form.tsx", "utf8"), /if \(onCreated\) onCreated\(result\.group\);\s+else router\.refresh\(\);/);
});

test("every edit and delete asks for the password, is audited in the same transaction, and nothing is erased", () => {
  const source = readFileSync("src/lib/money-transfer-actions.ts", "utf8");
  const action = (name) => source.split(`export async function ${name}(`)[1].split(/^export async function /m)[0];
  for (const name of ["updateMoneyRecord", "deleteMoneyRecord", "removeMoneySlip"]) {
    assert.match(action(name), /requireReauthWhen\(formData, true\)/, name);
    assert.match(action(name), /auditChange\([\s\S]*?, tx\)/, name);
  }
  assert.match(action("saveMoneyPicks"), /requireReauthWhen\(formData, remove\.length > 0\)/);
  assert.match(action("saveMoneyPicks"), /auditChange\([\s\S]*?, tx\)/);
  // Records are only moved to the Recycle Bin. Links are the exception; the audit row keeps them.
  assert.deepEqual(Array.from(source.matchAll(/\.(\w+)\.(delete|deleteMany)\(/g), (match) => match[1]), ["moneyLink"]);
});

test("money records are part of backups (parents first) and the Recycle Bin clean-up", () => {
  const backup = readFileSync("src/lib/backup.ts", "utf8");
  assert.match(backup, /"moneyGroup",\s+"moneySent",\s+"moneyReceived",\s+"moneyLink",\s+"moneySlip",/);
  assert.match(backup, /backup\.data\.moneySlip \?\? \[\]\) add\(row\.fileUrl\)/);
  for (const table of ["moneySlip", "moneySent", "moneyReceived", "moneyGroup"]) {
    assert.match(readFileSync("src/lib/purge.ts", "utf8"), new RegExp(`prisma\\.${table}\\.delete`));
    assert.match(readFileSync("src/lib/recycle-bin.ts", "utf8"), new RegExp(`case "${table}"`));
  }
});

test("the migrations only add tables and copy rows (safe on the live database)", () => {
  for (const [folder, tables] of [["20261207000000_add_money_transfers", 2], ["20261208000000_money_sent_received_groups", 5]]) {
    const sql = readFileSync(`prisma/migrations/${folder}/migration.sql`, "utf8").replace(/^--.*$/gm, "");
    assert.doesNotMatch(sql, /\b(DROP|TRUNCATE|DELETE FROM|UPDATE "|RENAME)\b/);
    for (const [, table] of sql.matchAll(/ALTER TABLE (?:public\.)?"(\w+)"/g)) assert.match(table, /^Money/);
    assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) ?? []).length, tables, folder);
  }
});
