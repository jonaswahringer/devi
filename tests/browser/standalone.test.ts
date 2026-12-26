/** The example `usage/standalone/localFirst.ts` during outages, in Chromium. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { launchChromium } from "../support/chromium.ts";
import { serveItemSite } from "../support/itemSite.ts";
import type { Devi } from "@devi/core";
import type { LocalFirst } from "../../usage/standalone/localFirst.ts";

declare global {
  var item: LocalFirst;
}

let site: Awaited<ReturnType<typeof serveItemSite>>;
let browser: Browser;
let context: BrowserContext;
let page: Page;

beforeAll(async () => {
  [site, browser] = await Promise.all([serveItemSite("standalonePage.ts"), launchChromium()]);
});
beforeEach(async () => {
  site.reset();
  context = await browser.newContext();
  page = await context.newPage();
});
afterEach(() => context.close());
afterAll(async () => {
  await browser.close();
  site.stop();
});

/** Open the page and wait until it shows `<value> <status>`. */
async function open(options: string, text: string): Promise<void> {
  await page.goto(`${site.url}?${options}`);
  await expectPage(text);
}

async function expectPage(text: string): Promise<void> {
  await page.locator("#root").getByText(text, { exact: true }).waitFor({ timeout: 4000 });
}

test("shows the stored value while the current one loads", async () => {
  await open("", "one current");
  Object.assign(site.api, { body: "two", etag: '"2"' });
  const release = site.holdAnswers();
  await open("", "one loading");
  release();
  await expectPage("two current");
  expect(site.api.answers).toEqual([200, 200]);
});

test("keeps the stored value during an outage, and recovers without help", async () => {
  await open("", "one current");
  site.api.status = 503;
  await open("retry=300", "one failed");
  Object.assign(site.api, { status: 200, body: "two", etag: '"2"' });
  await expectPage("two current");
});

test("tries again as soon as the device is online", async () => {
  await open("", "one current");
  await context.setOffline(true);
  await page.evaluate(() => item.reload());
  await expectPage("one failed");
  Object.assign(site.api, { body: "two", etag: '"2"' });
  await context.setOffline(false);
  await expectPage("two current");
});

test("gives up on a request without an answer, and tries again", async () => {
  const release = site.holdAnswers();
  await open("timeout=200&retry=300", "- failed");
  release();
  await expectPage("one current");
});

test("does not repeat a request that the server rejects", async () => {
  site.api.status = 404;
  await open("retry=20", "- failed");
  await page.waitForTimeout(200);
  expect(site.api.answers).toEqual([404]);
});

test("overlapping reloads share one request", async () => {
  await open("", "one current");
  await page.evaluate(() => Promise.all([item.reload(), item.reload(), item.reload()]));
  expect(site.api.answers).toEqual([200, 304]);
});

test("after stop, nothing is shown, stored or tried again", async () => {
  const release = site.holdAnswers();
  await open("retry=20", "- loading");
  const keys = await page.evaluate(async () => {
    item.stop();
    await item.reload();
    return (globalThis as unknown as { devi: Devi }).devi.keys();
  });
  release();
  await page.waitForTimeout(100);
  expect(keys).toEqual([]);
  expect(await page.textContent("#root")).toBe("- loading");
});
