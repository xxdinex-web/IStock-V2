// Every page and server action must check the login itself (see src/lib/session.ts): actions can be
// called without rendering a page, and the (app) layout doesn't run again between pages.
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const files = readdirSync("src", { recursive: true })
  .map((name) => `src/${String(name).replaceAll("\\", "/")}`)
  .filter((name) => /\.tsx?$/.test(name) && !name.includes("/ui-test/"))
  .map((name) => ({ name, source: readFileSync(name, "utf8").replaceAll("\r\n", "\n").replace(/^\s*\/\/.*\n/gm, "") }));

/** Name and first lines of every server action: inline ones, and exports of "use server" files. */
function actions({ name, source }) {
  const found = [];
  for (const match of source.matchAll(/async function (\w+)\([^\n]*\n\s+"use server";\n/g)) {
    found.push({ id: `${name} ${match[1]}`, start: source.slice(match.index + match[0].length).trimStart().split("\n").slice(0, 4).join("\n") });
  }
  if (source.startsWith('"use server"')) {
    const exported = source.split(/^export async function /m).slice(1);
    for (const part of exported) found.push({ id: `${name} ${part.match(/^\w+/)[0]}`, start: part.slice(part.match(/Promise<[^\n]*> \{\n/).index).split("\n").slice(0, 7).join("\n") });
  }
  return found;
}

// The check has to refuse, not just look up who is calling.
const REFUSES = [
  /await require(User|Manager|Admin)\(\)/,
  /if \(!\(await current(User|Manager)\(\)\)\) return/,
  /const (user|actor) = await (currentUser|currentManager|requireManager|requireAdmin|viewer)\(\);\n\s*if \(!(user|actor)\b[^\n]*\) return/,
  /const session = await getServerSession\(authOptions\);\n\s*if \(!session\?\.user\b[^\n]*\) return/,
  /const actor = await getServerSession\(authOptions\);\n\s*if \(!can\w+\(actor\?\.user\?\.role[^\n]*\) (return|redirect)/,
];

test("every server action refuses signed-out callers first", () => {
  const all = files.flatMap(actions);
  const declared = files.reduce((sum, { source }) => sum + (source.match(/^\s+"use server";$/gm) ?? []).length, 0);
  assert.equal(all.filter(({ id }) => id.includes(".tsx ")).length, declared, "some inline actions weren't recognised — keep the signature on one line");
  assert.ok(all.length >= 85, `only ${all.length} actions found — is the pattern still right?`);
  const open = all.filter(({ start }) => !REFUSES.some((pattern) => pattern.test(start))).map(({ id }) => id);
  assert.deepEqual(open, [], "Start these actions with a check from src/lib/session.ts");
});

test("every page checks the login before loading data", () => {
  // No data of its own: the help text, and wrappers around AccessoryCategoryPage (checked below).
  const exempt = new Set(["help", "items/cables", "items/chargers", "items/handsfree", "items/other"].map((path) => `src/app/(app)/${path}/page.tsx`));
  const pages = files.filter(({ name }) => name.startsWith("src/app/(app)/") && name.endsWith("/page.tsx"));
  assert.ok(pages.length >= 25);
  const open = pages.filter(({ name, source }) => !exempt.has(name) && !/export default async function [^\n]*\{\n  await requireUser\(\);/.test(source)).map(({ name }) => name);
  assert.deepEqual(open, [], "Start these pages with: await requireUser();");
  for (const name of exempt) assert.doesNotMatch(files.find((file) => file.name === name).source, /prisma/, name);
  assert.match(files.find(({ name }) => name.endsWith("accessory-category-page.tsx")).source, /\}: Props\) \{\n  await requireUser\(\);/);
});

test("purchase prices stay out of what staff receive", () => {
  const source = (name) => files.find((file) => file.name === name).source;
  const accessories = source("src/components/items/accessory-category-page.tsx");
  assert.ok(accessories.includes("purchasePrice: showCost ? Number(item.purchasePrice) : undefined"), "must not be sent to the browser");
  assert.ok(accessories.includes('canViewCost(user.role) && formData.has("purchasePrice")'), "a staff edit must keep the stored price");
  const supplier = source("src/app/(app)/suppliers/[id]/page.tsx").split(/\n/);
  for (const field of ["lot.total", "lot.paid", "lot.remaining", "row.cost / row.units"]) assert.ok(supplier.find((line) => line.includes(`formatMoney(${field})`)).includes("showCost ?"), field);
});

test("money and user actions check the role on the server, not only in the page", () => {
  const start = (id) => files.flatMap(actions).find((action) => action.id === `src/app/(app)/${id}`).start;
  for (const name of ["createUser", "updateUser", "resetUserPassword"]) assert.match(start(`settings/page.tsx ${name}`), /await requireAdmin\(\)/, name);
  for (const name of ["recordLotPayment", "updateLotPayment", "editShippingCost", "editClearanceCharges", "updatePhoneCosts"]) assert.match(start(`lots/[id]/page.tsx ${name}`), /(require|current)Manager\(\)/, name);
  assert.match(start("sales/[id]/page.tsx recordPayment"), /requireManager\(\)/);
});
