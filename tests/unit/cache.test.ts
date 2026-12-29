import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import type { DeviOptions } from "@devi-cache/core";
import { createCache, DeviError, type Store } from "@devi-cache/core/internal";
import { MemoryStore } from "../support/memoryStore.ts";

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

describe("limits", () => {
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

  test("renewing counts as using, also within one millisecond", async () => {
    const { devi } = createTestCache({ maxEntries: 2 });
    await devi.set("a", 1);
    await devi.set("b", 1);
    await devi.renew("a");
    await devi.set("c", 1);
    expect(await devi.keys()).toEqual(["a", "c"]);
  });

  test("keeps the total size below maxSize", async () => {
    const { devi } = createTestCache({ maxSize: 100 });
    const value = "x".repeat(37); // 40 with quotes and key
    for (const key of ["a", "b", "c"]) await devi.set(key, value);
    expect(await devi.keys()).toEqual(["b", "c"]);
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

  test("warns once about a large JSON value, not about bytes", async () => {
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    const { devi } = createTestCache();
    await devi.set("bytes", new Uint8Array(2_000_000));
    await devi.set("small", "x".repeat(999_000));
    for (let i = 0; i < 2; i++) await devi.set("feed", "x".repeat(2_500_000));
    expect(warnings.mock.calls).toEqual([[expect.stringContaining('"feed" is 2.5 MB of JSON')]]);
    warnings.mockRestore();
  });

  test("rejects limits that make no sense", () => {
    for (const options of [{ maxSize: 0 }, { maxSize: NaN }]) {
      expect(() => createTestCache(options)).toThrow(RangeError);
    }
    createTestCache({ maxSize: Infinity });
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

  test("closes a store that it can't clean up", async () => {
    let closed = 0;
    class BrokenStore extends MemoryStore {
      override async cleanUp(): Promise<void> {
        throw new Error("damaged");
      }
      override async close(): Promise<void> {
        closed += 1;
      }
    }
    const { devi } = createTestCache({}, new BrokenStore());
    await expect(devi.get("a")).rejects.toMatchObject({ code: "storage" });
    expect(closed).toBe(1);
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
