// The audit trail: what it shows, what it must never show, how long it's kept, and that nothing in
// the app can change it. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { tsImport } from "tsx/esm/api";

const audit = await tsImport("../../src/lib/audit-view.ts", import.meta.url);
const files = readdirSync("src", { recursive: true })
  .map((name) => `src/${String(name).replaceAll("\\", "/")}`)
  .filter((name) => /\.tsx?$/.test(name))
  .map((name) => ({ name, source: readFileSync(name, "utf8").replaceAll("\r\n", "\n") }));
const source = (name) => files.find((file) => file.name === name).source;

// Rows of the same table that aren't the audit trail.
const PRIVATE = ["PasswordChange", "PasswordReset", "LoginFailure", "ReauthFailure", "AppError", "BackupImport", "CompanyProfile", "ItemComment"];
const BUSINESS = ["CompanyProfile", "ItemComment", "PhonePriceChange", "AppError", "BackupImport", "LoginFailure", "PasswordChange", "PasswordReset"];

test("passwords, logins, errors and business data are never shown", () => {
  for (const action of PRIVATE) assert.equal(action in audit.AUDIT_ACTIONS, false, action);
  for (const actions of Object.values(audit.AUDIT_FILTERS)) for (const action of actions) assert.ok(action in audit.AUDIT_ACTIONS, action);
  assert.deepEqual(Object.values(audit.AUDIT_FILTERS).flat().sort(), Object.keys(audit.AUDIT_ACTIONS).sort(), "each action has a filter");
});

test("only the audit trail is removed after 30 days, never company details, comments or price history", () => {
  for (const action of BUSINESS) assert.equal(audit.PURGED_AUDIT_ACTIONS.includes(action), false, action);
  const purge = source("src/lib/purge.ts");
  assert.match(purge, /SOFT_DELETE_RETENTION_DAYS = 30;/);
  assert.match(purge, /auditLog\.deleteMany\(\{ where: \{ action: \{ in: \[\.\.\.PURGED_AUDIT_ACTIONS\] \}, createdAt: \{ lt: cutoff \} \} \}\)/);
});

test("nothing else in the app edits or deletes audit rows", () => {
  const writers = files.flatMap(({ name, source }) => Array.from(source.matchAll(/auditLog\s*\.(update|updateMany|upsert|delete|deleteMany)\(/g), (match) => `${name} ${match[1]}`));
  assert.deepEqual(writers.sort(), ["src/lib/error-report-actions.ts update", "src/lib/item-comments.ts delete", "src/lib/purge.ts deleteMany"]);
  // Those two take an id from the browser, so they must refuse any row that isn't theirs.
  assert.match(source("src/lib/item-comments.ts"), /log\.action !== ITEM_COMMENT_ACTION\) return/);
  assert.match(source("src/lib/error-report-actions.ts"), /row\.action !== APP_ERROR_ACTION/);
  assert.deepEqual(files.filter(({ source }) => /\$(execute|query)Raw/.test(source) && /AuditLog/.test(source)).map(({ name }) => name), []);
});

test("an audit row is saved together with its change, or not at all", () => {
  const apart = files.flatMap(({ name, source }) =>
    Array.from(source.matchAll(/await auditChange\(([^\n]*)/g))
      .filter((match) => !/, tx\);?$/.test(match[1].trim()))
      .map((match) => `${name}: ${match[1].slice(0, 60)}`)
  );
  assert.deepEqual(apart, [], "pass the transaction, or put auditChange in prisma.$transaction([...])");
});

test("every file that deletes records writes to the audit", () => {
  const silent = files.filter(({ name, source }) => /deletedAt: (new Date\(\)|now)\b/.test(source) && !source.includes("auditChange(")).map(({ name }) => name);
  assert.deepEqual(silent, []);
});

test("the page checks the role before loading anything, and Settings no longer lists raw rows", () => {
  const page = source("src/app/(app)/audit/page.tsx");
  assert.ok(page.indexOf("canViewCost(viewer") > 0 && page.indexOf("canViewCost(viewer") < page.indexOf("loadAudit({"));
  assert.doesNotMatch(page, /"use server"/, "read-only");
  assert.doesNotMatch(source("src/app/(app)/settings/page.tsx"), /auditLog\.findMany/);
});

test("password confirmation is limited, like the login", () => {
  const reauth = source("src/lib/reauth.ts");
  assert.ok(reauth.indexOf("failures >= LOGIN_LOCKOUT_THRESHOLD") < reauth.indexOf("await verifyCredentials("));
});

test("changes read as from → to, with names instead of ids", () => {
  const id = "cmabcdefghijklmnopqrstuvw";
  const details = { record: "x", changes: [{ field: "lkrAmount", before: "100", after: "200" }, { field: "supplierId", before: "", after: id }], lotId: id };
  const view = audit.describeAudit("SensitiveEdit", details, new Map([[id, "Lot 12"]]));
  assert.deepEqual(view.changes, [{ field: "LKR sent", before: "100", after: "200" }, { field: "Supplier", before: "", after: "Lot 12" }]);
  assert.deepEqual(view.facts, [{ field: "Lot", value: "Lot 12" }]);
  assert.deepEqual(audit.idsIn(details), [id, id]);
  assert.deepEqual(audit.describeAudit("PhonePriceChange", { field: "retailPrice", oldPrice: 5, newPrice: 6 }).changes, [{ field: "Retail price", before: "5", after: "6" }]);
  assert.deepEqual(audit.describeAudit("SensitiveEdit", { field: "lot", imei: "1", from: "A", to: "B", fromLotId: "q" }).changes, [{ field: "Lot", before: "A", after: "B" }], "older rows");
});

test("secrets are dropped wherever they are, and odd details don't break the page", () => {
  const details = { passwordHash: "SECRET", nested: { resetToken: "SECRET", name: "ok" }, changes: [{ field: "password", before: "SECRET", after: "SECRET" }], list: [{ fileUrl: "SECRET" }] };
  const view = audit.describeAudit("SensitiveDelete", details);
  assert.doesNotMatch(JSON.stringify(view), /SECRET/);
  assert.deepEqual(view.facts, [{ field: "Nested", value: "Name: ok" }]);
  for (const odd of [null, undefined, "text", 5, [], { changes: "x" }, { changes: [null, 1] }]) assert.ok(audit.describeAudit("Delete", odd));
});

test("records restored from the Recycle Bin are named like the rest", () => {
  assert.deepEqual(["lot", "variant", "model", "lotPayment", "moneySent", "MoneySent"].map(audit.auditEntity), ["Lot", "PhoneVariant", "PhoneModel", "LotPayment", "MoneySent", "MoneySent"]);
  assert.deepEqual(audit.auditEntityTypes("PhoneVariant"), ["PhoneVariant", "phoneVariant", "variant"]);
  const kinds = source("src/app/(app)/recycle-bin/page.tsx").match(/const KINDS: RecycleKind\[\] = \[(.*)\];/)[1].match(/\w+/g);
  for (const kind of kinds) assert.ok(audit.AUDIT_ENTITIES[audit.auditEntity(kind)], kind);
});
