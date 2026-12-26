import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { type DeviOptions, refresh } from "@devi-cache/core";
import { createCache, DeviError, type Store, StoreLostError } from "@devi-cache/core/internal";
import { MemoryStore } from "../../packages/core/dist/memoryStore.js";

const START = new Date("2026-01-01T00:00:00Z").getTime();

beforeEach(() => void setSystemTime(START));
afterEach(() => void setSystemTime());

function createTestCache(options: DeviOptions = {}, store: Store = new MemoryStore()) {
  return { devi: createCache({ ...options, openStore: async () => store }), store };
}

describe("values", () => {
  test("returns JSON values, bytes and the details of the entry", async () => {
    const { devi } = createTestCache();
    await devi.set("user", { name: "Ada" }, { etag: '"1"', ttl: 1000 });
    expect(await devi.get("user")).toEqual({
      key: "user",
      value: { name: "Ada" },
      etag: '"1"',
      updatedAt: START,
      expiresAt: START + 1000,
    });
    await devi.set("bytes", new Uint8Array([1, 2]));
    expect((await devi.get("bytes"))?.value).toEqual(new Uint8Array([1, 2]));
    for (const value of [null, 0, "", false]) {
      await devi.set("falsy", value);
      expect(await devi.get("falsy")).toMatchObject({ value });
    }
  });

  test("stores the value as it was at the time of the call", async () => {
    const { devi } = createTestCache();
    const user = { name: "Ada" };
    const bytes = new Uint8Array([1]);
    const writes = [devi.set("user", user), devi.set("bytes", bytes)];
    user.name = "changed";
    bytes[0] = 9;
    await Promise.all(writes);
    expect((await devi.get("user"))?.value).toEqual({ name: "Ada" });
    expect((await devi.get("bytes"))?.value).toEqual(new Uint8Array([1]));
  });

  test("rejects values that JSON can't express", async () => {
    const { devi } = createTestCache();
    await expect(devi.set("a", undefined)).rejects.toThrow("undefined");
    await expect(devi.set("a", () => {})).rejects.toThrow("function");
  });

  test("uses a custom serializer", async () => {
    const serializer = {
      stringify: (value: unknown) => String((value as Date).getTime()),
      parse: (text: string) => new Date(Number(text)),
    };
    const { devi } = createTestCache({ serializer });
    await devi.set("date", new Date(5));
    expect((await devi.get("date"))?.value).toEqual(new Date(5));
  });

  test("says which value can't be stored or read", async () => {
    const fail = () => {
      throw new DeviError("storage", "bad format");
    };
    const store = new MemoryStore();
    await createTestCache({}, store).devi.set("a", 1);
    const { devi } = createTestCache({ serializer: { stringify: fail, parse: fail } }, store);
    await expect(devi.set("a", 1)).rejects.toMatchObject({
      name: "DeviError",
      message: 'The value of "a" can\'t be stored: bad format',
    });
    await expect(devi.get("a")).rejects.toMatchObject({
      name: "DeviError",
      message: 'The value of "a" can\'t be read: bad format',
    });
    const bytes = new Uint8Array(1);
    structuredClone(bytes, { transfer: [bytes.buffer] });
    await expect(devi.set("bytes", bytes)).rejects.toMatchObject({
      name: "DeviError",
      message: expect.stringContaining('The value of "bytes" can\'t be stored: '),
    });
  });
});

describe("reporting problems", () => {
  class FragileStore extends MemoryStore {
    failure: Error | undefined;
    override async read(key: string) {
      if (this.failure && this.failure.name !== "QuotaExceededError") throw this.failure;
      return super.read(key);
    }
    override async write(...args: Parameters<MemoryStore["write"]>) {
      if (this.failure) throw this.failure;
      return super.write(...args);
    }
  }

  function createReportingCache(options: DeviOptions = {}) {
    const reported: string[] = [];
    const store = new FragileStore();
    const onCacheError = ({ code }: DeviError) => void reported.push(code);
    const { devi } = createTestCache({ onCacheError, ...options }, store);
    const load = (key = "a") => refresh(devi, key, async () => "value");
    return { devi, store, reported, load };
  }

  test("reports a problem once while it lasts, and again if it comes back", async () => {
    const { store, reported, load } = createReportingCache();
    store.failure = new Error("damaged");
    for (let i = 0; i < 3; i++) expect(await load()).toBe("value");
    expect(reported).toEqual(["storage"]);
    store.failure = undefined;
    await load();
    store.failure = new Error("damaged");
    await load();
    expect(reported).toEqual(["storage", "storage"]);
  });

  test("a full disk lasts until a value is stored, whatever else works meanwhile", async () => {
    const { store, reported, load, devi } = createReportingCache();
    store.failure = new DOMException("No space", "QuotaExceededError");
    for (let i = 0; i < 3; i++) {
      await load();
      await devi.renew("missing");
      await devi.delete("a");
    }
    expect(reported).toEqual(["quota"]);
    await expect(devi.set("a", 1)).rejects.toMatchObject({ code: "quota" });
    expect(reported).toEqual(["quota"]);
  });

  test("a value that is too large is reported once for each key", async () => {
    const { reported, load, devi } = createReportingCache({ maxSize: 8 });
    for (const key of ["large 1", "large 2", "large 1", "a"]) {
      await load(key);
      await devi.set("b", 1);
    }
    expect(reported).toEqual(["quota", "quota"]);
  });

  test("a value that is too large again after a smaller one is reported again", async () => {
    const { reported, devi } = createReportingCache({ maxSize: 8 });
    for (const value of ["too large", "ok", "too large"]) await refresh(devi, "a", async () => value);
    expect(reported).toEqual(["quota", "quota"]);
  });

  test("a value that can't be serialized is reported once for each key", async () => {
    const { reported, devi } = createReportingCache();
    for (const key of ["a", "b", "a", "b"]) await refresh(devi, key, async () => 1n);
    expect(reported).toEqual(["storage", "storage"]);
  });

  test("errors of direct calls are thrown, not reported", async () => {
    const { store, reported, devi } = createReportingCache();
    store.failure = new Error("damaged");
    await expect(devi.get("a")).rejects.toMatchObject({ code: "storage" });
    expect(reported).toEqual([]);
  });

  test("an onCacheError that throws does not stop the app", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const { store, load } = createReportingCache({
      onCacheError: () => {
        throw new Error("logging failed");
      },
    });
    store.failure = new Error("damaged");
    expect(await load()).toBe("value");
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});

describe("limits and versions", () => {
  test("keeps the total size below maxSize, for session entries on their own", async () => {
    const { devi } = createTestCache({ maxSize: 100 });
    const value = "x".repeat(37); // 40 with quotes and key
    for (const key of ["a", "b", "c"]) await devi.set(key, value);
    expect(await devi.keys()).toEqual(["b", "c"]);
    await devi.set("s", value, { retention: "session" });
    expect(await devi.keys()).toEqual(["b", "c", "s"]);
  });

  test("refuses a value that is larger than the whole cache, and keeps the old one", async () => {
    const { devi } = createTestCache({ maxSize: 20 });
    await devi.set("a", "old");
    await expect(devi.set("a", "x".repeat(50))).rejects.toMatchObject({
      code: "quota",
      message: expect.stringContaining("maxSize"),
    });
    await expect(devi.set("a", new Uint8Array(50))).rejects.toMatchObject({ code: "quota" });
    expect((await devi.get("a"))?.value).toBe("old");
  });

  test("never returns entries of another version, and removes them when it opens", async () => {
    const store = new MemoryStore();
    const first = createTestCache({ version: 1 }, store).devi;
    await first.set("a", "old shape", { etag: '"1"' });
    const second = createTestCache({ version: 2 }, store).devi;
    expect(await second.get("a")).toBeUndefined();
    expect(await store.read("a")).toBeUndefined();
    // A tab with the old app is still open and goes on writing.
    await first.set("a", "old shape", { etag: '"1"' });
    expect(await second.get("a")).toBeUndefined();
    expect(await second.renew("a")).toBe(false);
    expect(await second.keys()).toEqual([]);
    await second.set("a", "new shape");
    expect((await second.get("a"))?.value).toBe("new shape");
    expect(await first.get("a")).toBeUndefined();
  });

  test("warns once about a large JSON value, not about bytes", async () => {
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    const { devi } = createTestCache();
    await devi.set("bytes", new Uint8Array(2_000_000));
    await devi.set("small", "x".repeat(999_000));
    for (let i = 0; i < 2; i++) await devi.set("feed", "x".repeat(2_500_000));
    expect(warnings.mock.calls).toEqual([[expect.stringContaining('"feed" is 2.5 MB of JSON')]]);
    warnings.mockRestore();
  });

  test("deleting works across versions", async () => {
    const store = new MemoryStore();
    const [first, second] = [1, 2].map((version) => createTestCache({ version }, store).devi);
    await second!.keys();
    await first!.set("a", "private");
    await second!.delete("a");
    expect(await store.read("a")).toBeUndefined();
  });

  test("rejects limits and versions that make no sense", () => {
    for (const options of [{ maxSize: 0 }, { maxSize: NaN }, { version: 1.5 }, { version: NaN }]) {
      expect(() => createTestCache(options)).toThrow(RangeError);
    }
    createTestCache({ maxSize: Infinity, version: 0 });
  });
});

describe("lifetime", () => {
  test("an entry is gone once its ttl is over", async () => {
    const { devi } = createTestCache({ ttl: 1000 });
    await devi.set("default", 1);
    await devi.set("longer", 1, { ttl: 5000 });
    await devi.set("forever", 1, { ttl: Infinity });
    setSystemTime(START + 999);
    expect(await devi.size()).toBe(3);
    setSystemTime(START + 1000);
    expect(await devi.get("default")).toBeUndefined();
    expect(await devi.keys()).toEqual(["forever", "longer"]);
  });

  test("renew restarts the lifetime and counts as an update", async () => {
    const { devi } = createTestCache({ ttl: 1000 });
    await devi.set("a", 1, { etag: '"1"' });
    setSystemTime(START + 600);
    expect(await devi.renew("a", { etag: '"other"' })).toBe(false);
    expect(await devi.renew("a", { etag: '"1"' })).toBe(true);
    setSystemTime(START + 1500);
    expect(await devi.get("a")).toMatchObject({ value: 1, updatedAt: START + 600 });
    setSystemTime(START + 1600);
    expect(await devi.renew("a")).toBe(false);
  });

  test("expired entries are deleted when the cache opens", async () => {
    const store = new MemoryStore();
    await createTestCache({ ttl: 1000 }, store).devi.set("old", 1);
    setSystemTime(START + 1000);
    await createTestCache({}, store).devi.size();
    expect(await store.read("old")).toBeUndefined();
  });

  test("rejects invalid options", async () => {
    for (const ttl of [0, -1, NaN]) {
      expect(() => createTestCache({ ttl })).toThrow(RangeError);
      await expect(createTestCache().devi.set("a", 1, { ttl })).rejects.toThrow(RangeError);
    }
    for (const maxEntries of [0, 1.5, NaN]) {
      expect(() => createTestCache({ maxEntries })).toThrow(RangeError);
    }
  });
});

describe("retention", () => {
  test("session entries never reach the persistent store", async () => {
    const { devi, store } = createTestCache();
    await devi.set("secret", 1, { retention: "session" });
    await devi.set("normal", 1);
    expect(await store.keys(START, 1)).toEqual(["normal"]);
    expect(await devi.keys()).toEqual(["normal", "secret"]);
    expect((await devi.get("secret"))?.value).toBe(1);
    expect(await createTestCache({}, store).devi.keys()).toEqual(["normal"]);
  });

  test("a key is in one place only, and the last call wins", async () => {
    const { devi, store } = createTestCache();
    await Promise.all([
      devi.set("a", "disk"),
      devi.set("a", "memory", { retention: "session" }),
      devi.set("b", "memory", { retention: "session" }),
      devi.set("b", "disk"),
    ]);
    expect((await devi.get("a"))?.value).toBe("memory");
    expect((await devi.get("b"))?.value).toBe("disk");
    expect(await store.keys(START, 1)).toEqual(["b"]);
    expect(await devi.size()).toBe(2);
  });

  test("delete, clear and renew cover both places", async () => {
    const { devi } = createTestCache();
    const fill = () =>
      Promise.all([devi.set("disk", 1), devi.set("memory", 1, { retention: "session" })]);
    await fill();
    expect(await devi.renew("memory")).toBe(true);
    await devi.delete("disk");
    await devi.delete("memory");
    expect(await devi.size()).toBe(0);
    await fill();
    await devi.clear();
    expect(await devi.size()).toBe(0);
  });

  test("the least recently used entries go first, also within one millisecond", async () => {
    const { devi } = createTestCache({ maxEntries: 2 });
    await devi.set("z", 1);
    await devi.set("y", 1);
    await devi.set("x", 1);
    expect(await devi.keys()).toEqual(["x", "y"]);
    setSystemTime(START + 120_000);
    await devi.get("y");
    await devi.set("w", 1);
    expect(await devi.keys()).toEqual(["w", "y"]);
  });
});

describe("opening and closing", () => {
  test("opens once, on first use", async () => {
    let opened = 0;
    const devi = createCache({
      openStore: async () => {
        opened += 1;
        return new MemoryStore();
      },
    });
    expect(opened).toBe(0);
    await Promise.all([devi.get("a"), devi.set("a", 1), devi.keys()]);
    expect(opened).toBe(1);
  });

  test("tries again after opening failed", async () => {
    let attempts = 0;
    const devi = createCache({
      openStore: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("locked");
        return new MemoryStore();
      },
    });
    await expect(devi.get("a")).rejects.toMatchObject({ name: "DeviError", code: "storage" });
    await Bun.sleep(1);
    await devi.set("a", 1);
    expect(attempts).toBe(2);
  });

  test("does not try again where there is no storage", async () => {
    let attempts = 0;
    const devi = createCache({
      openStore: async () => {
        attempts += 1;
        throw new DeviError("unavailable", "blocked");
      },
    });
    for (let i = 0; i < 2; i++) {
      await expect(devi.get("a")).rejects.toMatchObject({ code: "unavailable", message: "blocked" });
      await Bun.sleep(1);
    }
    expect(attempts).toBe(1);
  });

  test("rejects calls after close", async () => {
    const { devi } = createTestCache();
    await devi.set("a", 1);
    await devi.close();
    await devi.close();
    await expect(devi.get("a")).rejects.toMatchObject({ code: "closed" });
  });

  test("names a full disk", async () => {
    class FullStore extends MemoryStore {
      override async write(): Promise<void> {
        throw new DOMException("No space", "QuotaExceededError");
      }
    }
    const { devi } = createTestCache({}, new FullStore());
    await expect(devi.set("a", 1)).rejects.toMatchObject({ code: "quota" });
  });
});

describe("a storage that stops answering", () => {
  /** Answers only while the gate is open. */
  class GatedStore extends MemoryStore {
    gate = Promise.withResolvers<void>();
    reads = 0;
    override async read(key: string) {
      this.reads += 1;
      await this.gate.promise;
      return super.read(key);
    }
    override async clear(removedAt: number) {
      await this.gate.promise;
      return super.clear(removedAt);
    }
  }

  test("calls time out, further ones fail at once, and it recovers", async () => {
    const store = new GatedStore();
    const devi = createCache({ openStore: async () => store, timeLimitMs: 40 });
    await devi.set("a", 1);
    await expect(devi.get("a")).rejects.toMatchObject({ name: "DeviError", code: "timeout" });
    await expect(devi.get("a")).rejects.toMatchObject({ code: "timeout" });
    await expect(devi.set("a", 2)).rejects.toMatchObject({ code: "timeout" });
    expect(store.reads).toBe(1);
    store.gate.resolve();
    await Bun.sleep(1);
    expect((await devi.get("a"))?.value).toBe(1);
  });

  test("a clear that timed out still happens later", async () => {
    const store = new GatedStore();
    const devi = createCache({ openStore: async () => store, timeLimitMs: 40 });
    await devi.set("a", 1);
    await expect(devi.get("a")).rejects.toMatchObject({ code: "timeout" });
    await expect(devi.clear()).rejects.toMatchObject({ code: "timeout" });
    store.gate.resolve();
    await Bun.sleep(1);
    expect(await devi.keys()).toEqual([]);
  });

  test("many slow calls don't time out as long as they get done one by one", async () => {
    class SlowStore extends MemoryStore {
      #last: Promise<unknown> = Promise.resolve();
      override read(key: string) {
        const result = this.#last.then(() => Bun.sleep(10)).then(() => super.read(key));
        this.#last = result;
        return result;
      }
    }
    const devi = createCache({ openStore: async () => new SlowStore(), timeLimitMs: 200 });
    const reads = Array.from({ length: 40 }, () => devi.get("a"));
    expect(await Promise.all(reads)).toHaveLength(40);
  });

  test("close does not wait forever", async () => {
    const devi = createCache({ openStore: () => new Promise(() => {}), timeLimitMs: 40 });
    devi.get("a").catch(() => {});
    await expect(devi.close()).rejects.toMatchObject({ code: "timeout" });
  });
});

describe("a lost store", () => {
  test("is replaced, and waiting calls run again in order", async () => {
    const working = new MemoryStore();
    class LostStore extends MemoryStore {
      override async write(): Promise<void> {
        throw new StoreLostError("gone");
      }
    }
    const stores = [new LostStore(), working];
    let opened = 0;
    const devi = createCache({ openStore: async () => stores[opened++]! });
    await Promise.all([devi.set("a", 1), devi.set("a", 2), devi.set("b", 1)]);
    expect((await devi.get("a"))?.value).toBe(2);
    expect(await devi.keys()).toEqual(["a", "b"]);
    expect(opened).toBe(2);
  });

  test("is reported if the next one is lost, too", async () => {
    class LostStore extends MemoryStore {
      override async read(): Promise<never> {
        throw new StoreLostError("gone");
      }
    }
    const devi = createCache({ openStore: async () => new LostStore() });
    await expect(devi.get("a")).rejects.toMatchObject({ code: "storage", message: "gone" });
  });
});
