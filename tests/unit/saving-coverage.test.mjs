// Every create / update / delete must show the loading screen, and every click that leaves the page
// must show a loading state at once (src/components/ui/saving.tsx, src/lib/navigation-store.ts).
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";

const files = readdirSync("src", { recursive: true })
  .map((name) => join("src", String(name)).replaceAll("\\", "/"))
  .filter((name) => name.endsWith(".tsx") && !name.includes("/ui-test/"))
  .map((name) => ({ name, source: readFileSync(name, "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "") }));

/** Source of each <form …>…</form> whose opening tag has action={…}. */
function actionForms(source) {
  return source
    .split("<form")
    .slice(1)
    .map((part) => part.split("</form>")[0])
    .filter((part) => /^[^<]*?\saction=\{/.test(part));
}

test("every form with a server action contains <FormSaving />", () => {
  const forms = files.flatMap(({ name, source }) => actionForms(source).map((form) => ({ name, form })));
  assert.ok(forms.length >= 25, `only ${forms.length} forms found — is the pattern still right?`);
  const missing = forms.filter(({ form }) => !form.includes("<FormSaving")).map(({ name }) => name);
  assert.deepEqual(missing, [], "Add <FormSaving /> inside these forms");
});

// useTransition() for reading, not saving.
const READS_ONLY = new Set(["src/components/sales/sale-picker-dialog.tsx", "src/components/ui/saving.tsx"]);

test("click and submit handlers save through useSavingTransition()", () => {
  const plain = files.filter(({ name, source }) => /\buseTransition\(/.test(source) && !READS_ONLY.has(name)).map(({ name }) => name);
  assert.deepEqual(plain, [], "Use useSavingTransition() from @/components/ui/saving for saves");
});

test("the loading screen is mounted once, for the whole app", () => {
  assert.equal((readFileSync("src/app/layout.tsx", "utf8").match(/<SavingOverlay \/>/g) ?? []).length, 1);
  assert.equal((readFileSync("src/app/(app)/layout.tsx", "utf8").match(/<ContentLoading>/g) ?? []).length, 2, "Full and Lite");
});

test("code that navigates by itself announces it first", () => {
  const silent = files.filter(({ name, source }) => /router\.push\(|window\.location\.href = /.test(source) && !source.includes("startNavigation(") && !name.includes("(auth)")).map(({ name }) => name);
  assert.deepEqual(silent, [], "Call startNavigation(url) before router.push(url)");
});

test("saving store: overlapping saves, failures and double endings", async () => {
  const store = await tsImport("../../src/lib/saving-store.ts", import.meta.url);
  assert.equal(store.savingLabel(), null);
  const endFirst = store.beginSaving("First");
  const endSecond = store.beginSaving("Second");
  assert.equal(store.savingLabel(), "Second");
  endSecond();
  endSecond();
  assert.equal(store.savingLabel(), "First", "ending one save twice must not end another");
  endFirst();
  assert.equal(store.isSaving(), false);
  await assert.rejects(store.whileSaving("Fails", async () => {
    assert.equal(store.savingLabel(), "Fails");
    throw new Error("no connection");
  }));
  assert.equal(store.isSaving(), false, "a failed save must not leave the screen blocked");
});

test("navigation store: what counts as leaving the page", async () => {
  const { navigationKind } = await tsImport("../../src/lib/navigation-store.ts", import.meta.url);
  const here = "https://app.test/money-sent?page=2";
  assert.equal(navigationKind(here, "/dashboard"), "page");
  assert.equal(navigationKind(here, "?page=3"), "same-page");
  for (const none of ["?page=2", "/money-sent?page=2#low", "#low", "/api/backup/export", "https://other.test/x", "mailto:a@b.c", "tel:123"]) assert.equal(navigationKind(here, none), null, none);
});
