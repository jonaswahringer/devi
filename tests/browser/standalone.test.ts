/** The example `usage/standalone/localFirst.ts` during outages, in Chromium. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { launchChromium } from "../support/chromium.ts";
import { serveItemSite } from "../support/itemSite.ts";
import type { Devi } from "@devi-cache/core";
import type { LocalFirst } from "../../usage/standalone/localFirst.ts";

declare global {
  var item: LocalFirst;
  var log: string[];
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

test("does not try again without retry delays", async () => {
  site.api.status = 503;
  await open("retry=never", "- failed");
  await Bun.sleep(200);
  expect(site.api.answers).toEqual([503]);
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

test("a connection that returns during a request starts the next try at once", async () => {
  site.holdAnswers();
  const requested = page.waitForRequest("**/api");
  await open("timeout=300", "- loading");
  await requested;
  await page.evaluate(() => dispatchEvent(new Event("online")));
  // Only the request that is already running stays without an answer.
  site.api.gate = Promise.resolve();
  await expectPage("one current");
  expect(await page.evaluate(() => log)).toEqual([
    "- loading", "fetch", "- failed", "- loading", "fetch", "one current",
  ]);
});

test("gives up on a request without an answer, and tries again", async () => {
  site.holdAnswers();
  const gaveUp = page.waitForEvent("requestfailed");
  await open("timeout=200&retry=300", "- failed");
  await gaveUp;
  site.api.gate = Promise.resolve();
  await expectPage("one current");
});

test("does not repeat a request that the server rejects", async () => {
  await page.clock.install();
  site.api.status = 404;
  await open("retry=1000", "- failed");
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await page.clock.runFor(5000);
  expect(await page.evaluate(() => log)).toEqual(["- loading", "fetch", "- failed"]);
});

test("overlapping reloads share one request", async () => {
  await open("", "one current");
  await page.evaluate(() => Promise.all([item.reload(), item.reload(), item.reload()]));
  expect(site.api.answers).toEqual([200, 304]);
});

test("stop cancels the request, and nothing is shown, stored or requested afterwards", async () => {
  const release = site.holdAnswers();
  const requested = page.waitForRequest("**/api");
  await open("", "- loading");
  await requested;
  const cancelled = page.waitForEvent("requestfailed");
  await page.evaluate(() => item.stop());
  await cancelled;
  release();
  const [keys, seen] = await page.evaluate(async () => {
    await item.reload();
    return [await (globalThis as unknown as { devi: Devi }).devi.keys(), log] as const;
  });
  expect(keys).toEqual([]);
  expect(seen).toEqual(["- loading", "fetch"]);
});

test("stop while the cache is being read prevents the request", async () => {
  await open("", "one current");
  const seen = await page.evaluate(async () => {
    log.length = 0;
    const reload = item.reload();
    // The read needs an answer from the worker, which can't arrive before the next task.
    while (log.length === 0) await Promise.resolve();
    item.stop();
    await reload;
    return log;
  });
  expect(seen).toEqual(["one loading"]);
});
