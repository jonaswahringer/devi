/** The web storage in a real Chromium: real IndexedDB, real workers, real reloads and tabs. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { launchChromium } from "../support/chromium.ts";
import { storeContract } from "../support/storeContract.ts";
import { serveTestSite, type TestSiteOptions } from "../support/testSite.ts";

type WebPackage = typeof import("@devi-cache/web");
type Devi = ReturnType<WebPackage["createDevi"]>;
declare global {
  var devi: Devi;
}

let browser: Browser;
let context: BrowserContext;
const sites: Bun.Server<undefined>[] = [];

beforeAll(async () => {
  browser = await launchChromium();
});
beforeEach(async () => {
  context = await browser.newContext();
});
afterEach(async () => {
  await context.close();
  for (const site of sites.splice(0)) site.stop(true);
});
afterAll(() => browser.close());

function startSite(options?: TestSiteOptions): string {
  const site = serveTestSite(options);
  sites.push(site);
  return site.url.href;
}

/** Open a tab with `devi` as a global. */
async function openTab(url: string, options = {}): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url);
  await startDevi(page, options);
  return page;
}

async function startDevi(page: Page, options = {}): Promise<void> {
  await page.evaluate(async (options) => {
    const { createDevi } = (await import("@devi-cache/web")) as WebPackage;
    globalThis.devi = createDevi(options);
  }, options);
}

/** Open a tab with `devi` and the `workers` it started as globals. */
async function openTabWithWorkers(): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript(() => {
    const workers: Worker[] = [];
    class RecordedWorker extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        workers.push(this);
      }
    }
    Object.assign(globalThis, { workers, Worker: RecordedWorker });
  });
  await page.goto(startSite());
  await startDevi(page);
  return page;
}

describe("store contract", () => {
  for (const name of Object.keys(storeContract)) {
    test(name, async () => {
      const page = await context.newPage();
      await page.goto(startSite());
      await page.evaluate(async (name) => {
        const load = (file: string) => import(file);
        const { storeContract } = await load("/tests/support/storeContract.ts");
        const { openWebStore } = await load("/packages/web/dist/openWebStore.js");
        await storeContract[name](await openWebStore("contract"));
      }, name);
    });
  }
});

describe("reloads and tabs", () => {
  test("entries survive a reload", async () => {
    const page = await openTab(startSite());
    await page.evaluate(async () => {
      await devi.set("disk", { n: 1 }, { etag: '"1"' });
      await devi.set("bytes", new Uint8Array([1, 2, 3]));
    });
    await page.reload();
    await startDevi(page);
    const result = await page.evaluate(async () => ({
      keys: await devi.keys(),
      disk: await devi.get("disk"),
      bytes: Array.from((await devi.get<Uint8Array>("bytes"))!.value),
    }));
    expect(result.keys).toEqual(["bytes", "disk"]);
    expect(result.disk).toMatchObject({ value: { n: 1 }, etag: '"1"' });
    expect(result.bytes).toEqual([1, 2, 3]);
  });

  test("two tabs share entries and the limit while both write", async () => {
    const url = startSite();
    const tabs = await Promise.all([1, 2].map(() => openTab(url, { maxEntries: 30 })));
    await Promise.all(
      tabs.map((tab, tabIndex) =>
        tab.evaluate(async (tabIndex) => {
          const writes = Array.from({ length: 50 }, (_, i) => devi.set(`${tabIndex}:${i}`, i));
          await Promise.all([...writes, devi.set("shared", { tabIndex }, { etag: `"${tabIndex}"` })]);
        }, tabIndex),
      ),
    );
    const [first, second] = await Promise.all(
      tabs.map((tab) =>
        tab.evaluate(async () => ({ keys: await devi.keys(), shared: await devi.get("shared") })),
      ),
    );
    expect(first!.keys).toHaveLength(30);
    expect(second).toEqual(first!);
    // Value and ETag always come from the same write.
    const { tabIndex } = first!.shared!.value as { tabIndex: number };
    expect(first!.shared!.etag).toBe(`"${tabIndex}"`);
  });

  test("names keep databases apart", async () => {
    const url = startSite();
    const a = await openTab(url, { name: "a" });
    const b = await openTab(url, { name: "b" });
    await a.evaluate(() => devi.set("key", 1));
    expect(await b.evaluate(() => devi.keys())).toEqual([]);
  });

  test("clearing in one tab also stops answers that another tab is waiting for", async () => {
    const url = startSite();
    const [first, second] = [await openTab(url), await openTab(url)];
    await first.evaluate(async () => {
      const { refresh } = await import("@devi-cache/core");
      const answer = Promise.withResolvers<string>();
      const refreshing = refresh(devi, "profile", () => answer.promise);
      Object.assign(globalThis, { finish: () => (answer.resolve("previous user"), refreshing) });
    });
    await second.evaluate(() => devi.clear());
    const keys = await first.evaluate(async () => {
      await (globalThis as unknown as { finish(): Promise<void> }).finish();
      return devi.keys();
    });
    expect(keys).toEqual([]);
  });

  test("a database with the layout of an older version starts over", async () => {
    const page = await context.newPage();
    await page.goto(startSite());
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const request = indexedDB.open("devi/default", 1);
          request.onupgradeneeded = () => request.result.createObjectStore("entries");
          request.onsuccess = () => (request.result.close(), resolve());
        }),
    );
    await startDevi(page);
    expect(await page.evaluate(async () => (await devi.set("a", 1), devi.keys()))).toEqual(["a"]);
  });

  test("deleting the database is not blocked, and the cache starts over", async () => {
    const page = await openTab(startSite());
    const keys = await page.evaluate(async () => {
      await devi.set("a", 1);
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase("devi/default");
        request.onsuccess = () => resolve();
        request.onblocked = () => reject(new Error("blocked"));
      });
      const afterDelete = await devi.keys();
      await devi.set("b", 1);
      return [afterDelete, await devi.keys()];
    });
    expect(keys).toEqual([[], ["b"]]);
  });
});

test("no value stays behind without its entry", async () => {
  const page = await openTab(startSite(), { maxEntries: 2 });
  const stored = await page.evaluate(async () => {
    for (const key of ["evicted", "removed", "kept"]) await devi.set(key, key);
    await devi.delete("removed");
    await devi.set("expired", 1, { ttl: 1 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await devi.set("new", 1);
    const database = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open("devi/default");
      request.onsuccess = () => resolve(request.result);
    });
    const keys = (store: string) =>
      new Promise<IDBValidKey[]>((resolve) => {
        const request = database.transaction(store).objectStore(store).getAllKeys();
        request.onsuccess = () => resolve(request.result);
      });
    const result = [await keys("details"), await keys("values")];
    database.close();
    return result;
  });
  expect(stored).toEqual([["kept", "new"], ["kept", "new"]]);
});

describe("worker", () => {
  const strict = "default-src 'self'; script-src 'self' 'unsafe-inline'";

  for (const [name, contentSecurityPolicy] of [
    ["starts without a security policy", undefined],
    ["starts if the security policy allows it", `${strict}; worker-src 'self' blob:`],
  ] as const) {
    test(name, async () => {
      const page = await openTab(startSite({ contentSecurityPolicy }));
      const value = await page.evaluate(async () => {
        await devi.set("a", 1);
        return (await devi.get("a"))?.value;
      });
      expect(value).toBe(1);
      expect(page.workers()).toHaveLength(1);
    });
  }

  for (const contentSecurityPolicy of [strict, "worker-src 'none'"]) {
    test(`says what to do if the security policy forbids it: ${contentSecurityPolicy}`, async () => {
      const page = await openTab(startSite({ contentSecurityPolicy }));
      const result = await page.evaluate(async () => {
        const starts: unknown[] = [];
        globalThis.Worker = class extends Worker {
          constructor(url: string | URL, options?: WorkerOptions) {
            starts.push(url);
            super(url, options);
          }
        };
        const errors = [];
        for (let i = 0; i < 2; i++) {
          errors.push(await devi.get("a").catch(({ code, message }) => ({ code, message })));
        }
        const { refresh } = await import("@devi-cache/core");
        const value = await refresh(devi, "a", async () => "from the network", { onCacheError() {} });
        return { errors, value, starts: starts.length };
      });
      const error = {
        code: "unavailable",
        message: expect.stringContaining("has to allow blob: workers"),
      };
      expect(result).toEqual({ errors: [error, error], value: "from the network", starts: 1 });
      expect(page.workers()).toHaveLength(0);
    });
  }

  test("starts without a network once the page has loaded", async () => {
    const page = await openTab(startSite());
    await context.setOffline(true);
    expect(await page.evaluate(async () => (await devi.set("a", 1), devi.keys()))).toEqual(["a"]);
    expect(page.workers()).toHaveLength(1);
  });

  test("keeps the page responsive while large values are written", async () => {
    const page = await openTab(startSite());
    const longestPause = await page.evaluate(async () => {
      const values = Array.from({ length: 10 }, () => new Uint8Array(5_000_000));
      await devi.set("warm-up", 1);
      let last = performance.now();
      let longest = 0;
      const timer = setInterval(() => {
        longest = Math.max(longest, performance.now() - last);
        last = performance.now();
      }, 1);
      for (const [i, value] of values.entries()) await devi.set(`large:${i}`, value);
      clearInterval(timer);
      return longest;
    });
    // Each value is copied in the page; everything else happens in the worker.
    expect(longestPause).toBeLessThan(200);
  });

  test("close ends the worker even if another tab blocks the database", async () => {
    const page = await context.newPage();
    await page.goto(startSite());
    // An open connection to an older version that does not make way.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const request = indexedDB.open("devi/default", 1);
          request.onsuccess = () => (Object.assign(globalThis, { blocker: request.result }), resolve());
        }),
    );
    await startDevi(page);
    const started = page.waitForEvent("worker");
    const reading = page.evaluate(() => devi.get("a").catch((error) => error.code));
    const closed = (await started).waitForEvent("close", { timeout: 3000 });
    expect(await page.evaluate(() => devi.close().catch((error) => error.code))).toBe("timeout");
    await closed;
    expect(await reading).toBe("timeout");
  });

  test("a sandboxed page has no storage, and devi says so", async () => {
    const page = await openTab(startSite({ contentSecurityPolicy: "sandbox allow-scripts" }));
    expect(await page.evaluate(() => devi.get("a").catch((error) => error.code))).toBe("unavailable");
  });

  test("close ends the worker", async () => {
    const page = await openTab(startSite());
    await page.evaluate(() => devi.set("a", 1));
    const closed = page.workers()[0]!.waitForEvent("close");
    await page.evaluate(() => devi.close());
    await closed;
  });
});

describe("recovery", () => {
  test("reconnects after the browser dropped the connection without an event", async () => {
    const page = await openTab(startSite());
    await page.evaluate(() => devi.set("a", 1));
    const worker = page.workers()[0]!;
    await worker.evaluate(() => {
      const connections = new Set<IDBDatabase>();
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args) {
        if (connections.size === 0) this.close();
        connections.add(this);
        return transaction.apply(this, args);
      };
      Object.assign(globalThis, { connections });
    });
    const values = await page.evaluate(async () => {
      const entries = await Promise.all([devi.get("a"), devi.get("a"), devi.set("b", 2)]);
      return [entries[0]?.value, entries[1]?.value];
    });
    expect(values).toEqual([1, 1]);
    const connections = await worker.evaluate(
      () => (globalThis as unknown as { connections: Set<IDBDatabase> }).connections.size,
    );
    expect(connections).toBe(2);
  });

  test("an interrupted write fails, and nothing done after it is undone", async () => {
    const page = await openTab(startSite());
    await page.evaluate(() => devi.set("a", "old"));
    await page.workers()[0]!.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        IDBObjectStore.prototype.put = put;
        const request = put.apply(this, args);
        request.addEventListener("success", () => this.transaction.abort());
        return request;
      };
    });
    const result = await page.evaluate(async () => {
      const [written] = await Promise.allSettled([devi.set("a", "new"), devi.delete("a")]);
      const a = await devi.get("a");
      await devi.set("b", 1);
      return { written: written.status, a, b: (await devi.get("b"))?.value };
    });
    expect(result).toEqual({ written: "rejected", a: undefined, b: 1 });
  });

  test("starts another worker after one ended without an event", async () => {
    const page = await openTabWithWorkers();
    const result = await page.evaluate(async () => {
      const { workers } = globalThis as unknown as { workers: Worker[] };
      await devi.set("a", 1);
      workers[0]!.terminate();
      const code = await devi.get("a").catch((error) => error.code);
      while (workers.length < 2) await new Promise((resolve) => setTimeout(resolve, 50));
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { code, value: (await devi.get("a"))?.value };
    });
    expect(result).toEqual({ code: "timeout", value: 1 });
  }, 10_000);

  test("a delete survives the loss of the worker, and the write before it does not come back", async () => {
    const page = await openTabWithWorkers();
    const result = await page.evaluate(async () => {
      const { workers } = globalThis as unknown as { workers: Worker[] };
      await devi.set("a", "stored");
      workers[0]!.terminate();
      const outcome = (call: Promise<unknown>) => call.then(() => "done", (error) => error.code);
      const outcomes = await Promise.all([outcome(devi.set("a", "late")), outcome(devi.delete("a"))]);
      while (workers.length < 2) await new Promise((resolve) => setTimeout(resolve, 50));
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { outcomes, a: await devi.get("a") };
    });
    expect(result).toEqual({ outcomes: ["timeout", "timeout"], a: undefined });
  }, 10_000);

  test("close keeps writes that are still running", async () => {
    const page = await openTab(startSite());
    const keys = await page.evaluate(async () => {
      const writes = Array.from({ length: 50 }, (_, i) => devi.set(`${i}`, i));
      await devi.close();
      await Promise.all(writes);
      const { createDevi } = (await import("@devi-cache/web")) as WebPackage;
      return createDevi().size();
    });
    expect(keys).toBe(50);
  });
});

test("a write that fails halfway leaves the old entry in place", async () => {
  // Chromium has no working switch for a full disk, so the error is raised by hand.
  const page = await openTab(startSite());
  await page.evaluate(() => devi.set("a", "old"));
  await page.workers()[0]!.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      IDBObjectStore.prototype.put = put;
      put.apply(this, args);
      throw new DOMException("No space", "QuotaExceededError");
    };
  });
  const result = await page.evaluate(async () => {
    const error = await devi.set("a", "new").then(
      () => undefined,
      ({ name, code }) => ({ name, code }),
    );
    return { error, value: (await devi.get("a"))?.value };
  });
  expect(result).toEqual({ error: { name: "DeviError", code: "quota" }, value: "old" });
});
