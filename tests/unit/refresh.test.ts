import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { type Devi, type DeviError, etagFetch, fresh, notModified, refresh } from "@devi-cache/core";
import { createCache } from "@devi-cache/core/internal";
import { z } from "zod";
import { MemoryStore } from "../support/memoryStore.ts";

let devi: Devi;
beforeEach(() => {
  devi = createCache({ openStore: async () => new MemoryStore() });
});

describe("refresh", () => {
  test("stores and returns a plain value", async () => {
    expect(await refresh(devi, "a", async () => [1], { ttl: 1000 })).toEqual([1]);
    const entry = await devi.get("a");
    expect(entry).toMatchObject({ value: [1], etag: undefined });
    expect(entry!.expiresAt! - entry!.updatedAt).toBe(1000);
  });

  test("passes the cached value on and keeps it when nothing changed", async () => {
    await devi.set("a", { n: 1 }, { etag: '"1"' });
    const value = await refresh<{ n: number }>(devi, "a", async ({ cached, etag }) => {
      expect({ cached, etag }).toEqual({ cached: { n: 1 }, etag: '"1"' });
      return notModified();
    });
    expect(value).toEqual({ n: 1 });
  });

  test("replaces value and ETag together", async () => {
    await devi.set("a", 1, { etag: '"1"' });
    await refresh(devi, "a", async () => fresh(2, { etag: '"2"' }));
    expect(await devi.get("a")).toMatchObject({ value: 2, etag: '"2"' });
  });

  test("does not mistake response fields for its own", async () => {
    for (const body of [{ data: 1, etag: "x" }, { notModified: true }, { value: 1 }]) {
      expect(await refresh<object>(devi, "a", async () => body)).toEqual(body);
      expect((await devi.get("a"))?.value).toEqual(body);
    }
  });

  test("keeps the entry if the fetcher fails", async () => {
    await devi.set("a", 1);
    const failing = refresh(devi, "a", () => Promise.reject(new Error("offline")));
    await expect(failing).rejects.toThrow("offline");
    expect((await devi.get("a"))?.value).toBe(1);
  });

  test("writes nothing after an abort", async () => {
    const controller = new AbortController();
    await refresh(devi, "a", async () => (controller.abort(), 1), { signal: controller.signal });
    expect(await devi.get("a")).toBeUndefined();
  });

  test("an answer that arrives after a removal is returned, but not stored", async () => {
    const removals = {
      clear: () => devi.clear(),
      delete: () => devi.delete("a"),
    };
    for (const [name, remove] of Object.entries(removals)) {
      const answer = Promise.withResolvers<string>();
      const refreshing = refresh(devi, "a", () => answer.promise);
      await remove();
      answer.resolve("previous user");
      expect(await refreshing).toBe("previous user");
      expect({ name, keys: await devi.keys() }).toEqual({ name, keys: [] });
      // A request that starts afterwards is stored again, even within the same millisecond.
      await refresh(devi, "a", async () => "next user");
      expect((await devi.get("a"))?.value).toBe("next user");
    }
  });

  test("the answer to the latest request wins, whatever arrives last", async () => {
    const [first, second] = [Promise.withResolvers<number>(), Promise.withResolvers<number>()];
    const refreshing = [first, second].map(({ promise }) => refresh(devi, "a", () => promise));
    second.resolve(2);
    await refreshing[1];
    first.resolve(1);
    expect(await refreshing[0]).toBe(1);
    expect((await devi.get("a"))?.value).toBe(2);
  });

  test("a value set while a request is running stays", async () => {
    await refresh(devi, "a", async () => {
      await devi.set("a", "changed by the user");
      return "from the server";
    });
    expect((await devi.get("a"))?.value).toBe("changed by the user");
  });

  test("does not wait for a cache that never answers", async () => {
    const stuck = createCache({ openStore: () => new Promise(() => {}), timeLimitMs: 40 });
    const errors: DeviError[] = [];
    const onCacheError = (error: DeviError) => void errors.push(error);
    expect(await refresh(stuck, "a", async () => 1, { onCacheError })).toBe(1);
    expect(errors.map((error) => error.code)).toEqual(["timeout", "timeout"]);
  });

  test("a late 304 does not extend an entry that changed meanwhile", async () => {
    await devi.set("a", 1, { etag: '"1"', ttl: 1000 });
    await refresh(devi, "a", async () => {
      await devi.set("a", 2, { etag: '"2"', ttl: 1000 });
      return notModified();
    });
    const entry = await devi.get("a");
    expect(entry).toMatchObject({ value: 2, etag: '"2"' });
    expect(entry!.expiresAt).toBeDefined();
  });

  test("a late 304 without an ETag does not extend a value that was set meanwhile", async () => {
    await devi.set("a", 1);
    await refresh(devi, "a", async () => {
      await devi.set("a", 2, { ttl: 1000 });
      return notModified();
    });
    expect((await devi.get("a"))!.expiresAt).toBeDefined();
  });

  test("a value that expires while the server confirms it is kept", async () => {
    await devi.set("a", 1, { etag: '"1"', ttl: 10 });
    await refresh(devi, "a", async () => (await Bun.sleep(20), notModified()));
    expect((await devi.get("a"))?.value).toBe(1);
  });

  test("a value that was removed does not come back when the server confirms it", async () => {
    for (const remove of [() => devi.delete("a"), () => devi.clear()]) {
      await devi.set("a", 1, { etag: '"1"' });
      expect(await refresh<number>(devi, "a", async () => (await remove(), notModified()))).toBe(1);
      expect(await devi.keys()).toEqual([]);
    }
  });

  test("rejects a 304 without a cached value", async () => {
    await expect(refresh(devi, "a", async () => notModified())).rejects.toThrow("nothing is cached");
  });

  test("goes on without a broken cache and reports it", async () => {
    const broken = createCache({ openStore: () => Promise.reject(new Error("broken")) });
    const errors: DeviError[] = [];
    const onCacheError = (error: DeviError) => void errors.push(error);
    expect(await refresh(broken, "a", async () => 1, { onCacheError })).toBe(1);
    expect(errors.map((error) => error.message)).toEqual(["broken", "broken"]);
  });

  test("an onCacheError that throws does not stop the refresh", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const broken = createCache({ openStore: () => Promise.reject(new Error("broken")) });
    const failNow = () => {
      throw new Error("logging failed");
    };
    const failLater = () => Promise.reject(new Error("logging failed"));
    for (const onCacheError of [failNow, failLater]) {
      expect(await refresh(broken, "a", async () => 1, { onCacheError })).toBe(1);
    }
    // Both for reading and for writing. A rejection nobody handles would fail this test.
    expect(log).toHaveBeenCalledTimes(4);
    log.mockRestore();
  });

  test("replaces an entry that can't be read any more", async () => {
    const store = new MemoryStore();
    const limits = { now: 0, maxEntries: 10, maxSize: 1_000_000 };
    const damaged = { key: "a", data: "{", etag: '"1"', updatedAt: 0, expiresAt: null, usedAt: 0, startedAt: 0, version: 1, size: 1 };
    await store.write(damaged, limits);
    const cache = createCache({ openStore: async () => store });
    await refresh(cache, "a", async ({ etag }) => etag ?? "no etag", { onCacheError() {} });
    expect((await cache.get("a"))?.value).toBe("no etag");
  });
});

describe("refresh with a schema", () => {
  const User = z.object({ name: z.string() });

  test("uses a stored value that fits, and treats any other as missing", async () => {
    await devi.set("a", { name: "Ada" }, { etag: '"1"' });
    await refresh(devi, "a", async ({ cached }) => (expect(cached).toEqual({ name: "Ada" }), notModified()), {
      schema: User,
    });
    await devi.set("a", { fullName: "Ada" }, { etag: '"1"' });
    const value = await refresh(
      devi,
      "a",
      async ({ cached, etag }) => {
        expect([cached, etag]).toEqual([undefined, undefined]);
        return { name: "Ada" };
      },
      { schema: User },
    );
    expect(value).toEqual({ name: "Ada" });
    expect((await devi.get("a"))?.value).toEqual({ name: "Ada" });
  });

  test("uses the stored value as the schema returns it", async () => {
    await devi.set("a", { age: "42" }, { etag: '"1"' });
    const schema = z.object({ age: z.coerce.number(), role: z.string().default("reader") });
    const expected = { age: 42, role: "reader" };
    const value = await refresh(devi, "a", async ({ cached }) => (expect(cached).toEqual(expected), notModified()), {
      schema,
    });
    expect(value).toEqual(expected);
  });

  test("goes on without the cache if the schema throws", async () => {
    await devi.set("a", 1);
    const schema = z.number().refine(() => {
      throw new Error("mistake in the schema");
    });
    const errors: DeviError[] = [];
    const onCacheError = (error: DeviError) => void errors.push(error);
    expect(await refresh(devi, "a", async () => 2, { schema, onCacheError })).toBe(2);
    expect(errors[0]?.message).toContain("a check that throws");
  });

  test("goes on without the cache if the schema has an asynchronous check", async () => {
    await devi.set("a", 1);
    const schema = z.number().refine(() => new Promise<boolean>(() => {}));
    const errors: DeviError[] = [];
    const onCacheError = (error: DeviError) => void errors.push(error);
    expect(await refresh(devi, "a", async () => 2, { schema, onCacheError })).toBe(2);
    expect(errors[0]?.message).toContain("asynchronous checks");
  });

  test("warns once if a value does not fit any more after JSON", async () => {
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    const schema = z.object({ at: z.date() });
    for (let i = 0; i < 2; i++) {
      await refresh(devi, "with a date", async () => ({ at: new Date() }), { schema });
    }
    await refresh(devi, "a", async () => ({ name: "Ada" }), { schema: User });
    expect(warnings.mock.calls.map(([text]) => text)).toEqual([
      expect.stringContaining('"with a date" does not fit its schema'),
    ]);
    warnings.mockRestore();
  });
});

describe("etagFetch", () => {
  let server: Bun.Server<undefined>;
  let current = { body: "one", etag: 'W/"1"' };
  const statuses: number[] = [];

  beforeAll(() => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        if (new URL(request.url).pathname === "/broken") return new Response("", { status: 503 });
        const isCurrent = request.headers.get("If-None-Match") === current.etag;
        statuses.push(isCurrent ? 304 : 200);
        const headers = { ETag: current.etag };
        return isCurrent
          ? new Response(null, { status: 304, headers })
          : Response.json({ body: current.body, token: request.headers.get("X-Token") }, { headers });
      },
    });
  });
  afterAll(() => server.stop(true));

  test("gets 200, then 304, then 200 with the changed value", async () => {
    const fetcher = etagFetch<{ body: string }>(server.url, { headers: { "X-Token": "t" } });
    const load = () => refresh(devi, "a", fetcher);
    expect(await load()).toEqual({ body: "one", token: "t" } as { body: string });
    expect(await load()).toMatchObject({ body: "one" });
    current = { body: "two", etag: 'W/"2"' };
    expect(await load()).toMatchObject({ body: "two" });
    expect(await load()).toMatchObject({ body: "two" });
    expect(statuses).toEqual([200, 304, 200, 304]);
    expect(await devi.get("a")).toMatchObject({ value: { body: "two" }, etag: 'W/"2"' });
  });

  test("throws other statuses as DeviHttpError", async () => {
    const failing = refresh(devi, "a", etagFetch(new URL("/broken", server.url)));
    await expect(failing).rejects.toMatchObject({ name: "DeviHttpError", status: 503 });
  });

  test("reads the response with a custom parser", async () => {
    const parse = async (response: Response) => new Uint8Array(await response.arrayBuffer());
    const bytes = await refresh(devi, "bytes", etagFetch(server.url, { parse }));
    expect(bytes).toBeInstanceOf(Uint8Array);
  });
});
