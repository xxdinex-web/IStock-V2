// Real-browser checks of the loading screens and the Money Sent form, against the UI harness
// (/ui-test/saving). No login, no database.
// Run: npm run test:ui
import { after, before, beforeEach, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chromium } from "playwright";

const PORT = Number(process.env.UI_TEST_PORT || 3210) + 1;
const URL = `http://localhost:${PORT}/ui-test/saving`;
const CHROME = process.env.CHROME_PATH || ["C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path) => existsSync(path));
let server;
let browser;
let page;

before(async () => {
  server = spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["next", "dev", "-p", String(PORT)], { env: { ...process.env, UI_TEST: "1" }, stdio: "ignore", shell: process.platform === "win32" });
  for (let attempt = 0; attempt < 180; attempt++) {
    if (await fetch(URL).then((response) => response.status === 200, () => false)) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  await fetch(URL.replace("/saving", "/forms"));
  browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
});
after(async () => {
  await browser?.close();
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(server.pid), "/T", "/F"]);
  else server.kill("SIGTERM");
});
beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  await page.goto(URL, { waitUntil: "networkidle" });
});
afterEach(() => page.close());

const overlay = () => page.getByTestId("saving-overlay");
const count = async (name) => Number(await page.getByTestId(name).textContent());
const settle = async () => {
  await overlay().waitFor({ state: "detached" });
  await page.reload({ waitUntil: "networkidle" });
};

test("a form shows the loading screen at once and a triple click saves once", async () => {
  const before = await count("form-count");
  await page.getByTestId("form-save").evaluate((button) => { button.click(); button.click(); button.click(); });
  await overlay().waitFor({ timeout: 500 });
  await page.keyboard.press("Enter");
  await settle();
  assert.equal(await count("form-count"), before + 1);
});

test("money sent: saves once however often it's pressed, then clears the form", async () => {
  const before = await count("transfer-count");
  await page.getByLabel("Amount in JPY").fill("100000");
  await page.getByLabel("Sent in LKR").fill("205000");
  assert.equal(await page.getByLabel("Rate", { exact: true }).inputValue(), "2.05");
  await page.getByRole("button", { name: "Save both" }).evaluate((button) => { button.click(); button.click(); });
  await overlay().waitFor({ timeout: 500 });
  assert.match(await overlay().textContent(), /Saving/);
  await overlay().waitFor({ state: "detached" });
  assert.equal(await page.getByLabel("Amount in JPY").inputValue(), "");
  await settle();
  assert.equal(await count("transfer-count"), before + 1);
});

test("money sent: typing a rate works out the LKR, and an unusual rate is pointed out", async () => {
  await page.getByLabel("Amount in JPY").fill("1000");
  await page.getByLabel("Rate", { exact: true }).fill("2.1");
  assert.equal(await page.getByLabel("Sent in LKR").inputValue(), "2100.00");
  await page.getByLabel("Amount in JPY").fill("2000");
  assert.equal(await page.getByLabel("Sent in LKR").inputValue(), "4200.00");
  await page.getByLabel("Sent in LKR").fill("42000");
  await page.getByText(/higher than your last JPY rate/).waitFor();
});

test("money sent: a refused save removes the loading screen and keeps what was typed", async () => {
  await page.getByLabel("Amount in JPY").fill("100");
  await page.getByLabel("Sent in LKR").fill("205");
  await page.getByRole("group", { name: "Sent in Sri Lanka" }).getByLabel("Note (optional)").fill("fail");
  await page.getByRole("button", { name: "Save both" }).click();
  await page.getByText("Refused by the harness.").waitFor();
  await overlay().waitFor({ state: "detached" });
  assert.equal(await page.getByLabel("Amount in JPY").inputValue(), "100");
});

test("money sent: files that aren't images or PDFs are refused", async () => {
  await page.getByLabel("Slips", { exact: true }).first().setInputFiles([{ name: "a.html", mimeType: "text/html", buffer: Buffer.from("x") }, { name: "slip.pdf", mimeType: "application/pdf", buffer: Buffer.from("x") }]);
  await page.getByText("a.html: only images and PDF files can be attached.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Remove slip.pdf" }).count(), 1);
});

test("money: sent only and received only show just that side", async () => {
  const side = (name) => page.getByRole("group", { name });
  assert.equal(await side("Sent in Sri Lanka").count() + (await side("Received abroad").count()), 2);
  await page.getByRole("button", { name: "Sent only" }).click();
  assert.equal(await side("Received abroad").count(), 0);
  assert.equal(await page.getByLabel("Rate", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "Received only" }).click();
  assert.equal(await side("Sent in Sri Lanka").count(), 0);
  await page.getByRole("button", { name: "Save money received" }).waitFor();
});

test("clicking a filter or tab shows Loading at once, then the content returns", async () => {
  await page.getByTestId("same-page-link").click();
  await page.getByTestId("content-loading").waitFor({ timeout: 500 });
  await page.getByTestId("content-loading").waitFor({ state: "detached" });
  assert.match(page.url(), /slow=1/);
});

test("clicking to another page swaps in the skeleton at once", async () => {
  await page.route("**/ui-test/forms*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });
  await page.getByTestId("other-page-link").click();
  await page.getByTestId("page-skeleton").waitFor({ timeout: 500 });
  assert.equal(await page.getByTestId("harness-ready").isVisible(), false);
  await page.getByTestId("sale-form").waitFor();
});

test("the Money Sent form and charts fit a small phone", async () => {
  await page.setViewportSize({ width: 320, height: 800 });
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(width <= 321, `page is ${width}px wide`);
});
