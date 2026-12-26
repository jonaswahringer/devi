/** `useLocalFirstQuery` with real React, TanStack Query and IndexedDB in Chromium. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { launchChromium } from "../support/chromium.ts";
import { serveItemSite } from "../support/itemSite.ts";

let site: Awaited<ReturnType<typeof serveItemSite>>;
let browser: Browser;
let context: BrowserContext;
let page: Page;

beforeAll(async () => {
  [site, browser] = await Promise.all([serveItemSite("localFirstPage.tsx"), launchChromium()]);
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

/** What the page shows: `<status> <fetchStatus> <data>`. */
async function expectPage(text: string): Promise<void> {
  const shows = page.waitForFunction(
    (text) => document.getElementById("root")!.textContent === text,
    text,
    { timeout: 5000 },
  );
  await shows.catch(async () => {
    expect(await page.textContent("#root")).toBe(text);
  });
}

test("first visit loads, second visit shows the cache before the server answers", async () => {
  const release = site.holdAnswers();
  await page.goto(site.url);
  await expectPage("pending fetching -");
  release();
  await expectPage("success idle one");

  const releaseUnchanged = site.holdAnswers();
  await page.reload();
  await expectPage("success fetching one");
  expect(site.api.answers).toEqual([200]);
  releaseUnchanged();
  await expectPage("success idle one");
  expect(site.api.answers).toEqual([200, 304]);

  Object.assign(site.api, { body: "two", etag: '"2"' });
  const releaseChanged = site.holdAnswers();
  await page.reload();
  await expectPage("success fetching one");
  releaseChanged();
  await expectPage("success idle two");
  expect(site.api.answers).toEqual([200, 304, 200]);
});

test("the cached value stays on screen if the server fails", async () => {
  await page.goto(site.url);
  await expectPage("success idle one");
  site.api.status = 500;
  await page.reload();
  await expectPage("error idle one");
});

test("staleTime also holds after a reload", async () => {
  await page.goto(`${site.url}?staleTime=60000`);
  await expectPage("success idle one");
  await page.reload();
  await expectPage("success idle one");
  await Bun.sleep(100);
  expect(site.api.answers).toEqual([200]);
});

test("an app update that expects another shape loads the value again", async () => {
  await page.goto(site.url);
  await expectPage("success idle one");
  // The server did not change, so with the old ETag it would answer 304 and the old value would stay.
  await page.goto(`${site.url}?app=new`);
  await expectPage("success idle ONE");
  await page.reload();
  await expectPage("success idle ONE");
  expect(site.api.answers).toEqual([200, 200, 304]);
});

test("a disabled query shows the cache without a request", async () => {
  await page.goto(site.url);
  await expectPage("success idle one");
  await page.goto(`${site.url}?enabled=false`);
  await expectPage("success idle one");
  expect(site.api.answers).toEqual([200]);
});

test("works without a cache if IndexedDB is missing, and says so once", async () => {
  const warnings: string[] = [];
  page.on("console", (message) => void warnings.push(message.text()));
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, "indexedDB", { value: undefined });
  });
  await page.goto(site.url);
  await expectPage("success idle one");
  expect(warnings.filter((text) => text.startsWith("[devi]"))).toHaveLength(1);
  await page.reload();
  await expectPage("success idle one");
  expect(site.api.answers).toEqual([200, 200]);
});

test("a changed query key shows the entry of the new key", async () => {
  await page.goto(`${site.url}?id=a`);
  await expectPage("success idle one");
  Object.assign(site.api, { body: "two", etag: '"2"' });
  await page.goto(`${site.url}?id=b`);
  await expectPage("success idle two");
  await page.goto(`${site.url}?id=a&enabled=false`);
  await expectPage("success idle one");
  await page.evaluate(() => globalThis.showId("b"));
  await expectPage("success idle two");
  await page.evaluate(() => globalThis.showId("unknown"));
  await expectPage("pending idle -");
});

test("a stored value that is still being read does not come back after a sign out", async () => {
  await page.goto(site.url.href);
  await expectPage("success idle one");
  await page.goto(`${site.url}?check=held`);
  await expectPage("pending idle -");
  const queries = await page.evaluate(async () => {
    // Long enough for the value to arrive from the worker and wait for the check.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await globalThis.signOut();
    globalThis.finishCheck();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return globalThis.queryClient.getQueryCache().getAll().length;
  });
  expect(queries).toBe(0);
});

test("a request goes out even if another tab blocks the storage", async () => {
  await page.goto(site.url);
  await expectPage("success idle one");
  const otherTab = await context.newPage();
  await otherTab.goto(site.url);
  await otherTab.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open("devi/default");
      request.onsuccess = () => resolve(request.result);
    });
    // A transaction stays open as long as it gets new requests.
    const entries = database.transaction("details", "readwrite").objectStore("details");
    const block = () => void (entries.get("a").onsuccess = block);
    block();
  });
  Object.assign(site.api, { body: "two", etag: '"2"' });
  await page.reload();
  await expectPage("success idle two");
});
