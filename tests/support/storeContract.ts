/**
 * What every platform's store has to do. Each function gets an empty store and throws if
 * it misbehaves. It has no dependencies, so it also runs inside a real browser.
 */
import type { Renewal, Store, StoredRecord } from "../../packages/core/src/store.ts";

const T0 = 1_000_000;
const noLimit = { now: T0, maxEntries: 1000, maxSize: 1_000_000 };

function record(key: string, fields: Partial<StoredRecord> = {}): StoredRecord {
  const defaults = { etag: null, updatedAt: T0, expiresAt: null, usedAt: T0 };
  return { key, data: `"${key}"`, size: 1, ...defaults, ...fields };
}

function equal(actual: unknown, expected: unknown, what: string): void {
  const show = (value: unknown) =>
    JSON.stringify(value, (_, v) => (v instanceof Uint8Array ? { bytes: [...v] } : (v ?? null)));
  if (show(actual) !== show(expected)) {
    throw new Error(`${what}: expected ${show(expected)}, got ${show(actual)}`);
  }
}

function renewal({ now = T0, ...fields }: Partial<Renewal>): Renewal {
  return { now, usedAt: now, expiresAt: null, ...fields };
}

async function sortedKeys(store: Store, now = T0): Promise<string[]> {
  return (await store.keys(now)).sort();
}

export const storeContract: Record<string, (store: Store) => Promise<void>> = {
  async "reads back every field"(store) {
    const full = record("a", { etag: 'W/"1"', expiresAt: T0 + 5, usedAt: T0 + 1, size: 7 });
    await store.write(full, noLimit);
    const stored = (await store.read("a"))!;
    for (const field of Object.keys(full) as (keyof StoredRecord)[]) {
      equal(stored[field], full[field], field);
    }
    equal(await store.read("missing"), undefined, "missing record");
  },

  async "keeps bytes as bytes and text as text"(store) {
    const bytes = new Uint8Array([0, 255, 128, 10]);
    await store.write(record("bytes", { data: bytes }), noLimit);
    await store.write(record("empty", { data: new Uint8Array() }), noLimit);
    await store.write(record("text", { data: '"grüße 🎄 \\u0000"' }), noLimit);
    bytes[0] = 99;
    const stored = (await store.read("bytes"))!.data;
    equal(stored instanceof Uint8Array, true, "is Uint8Array");
    equal(stored, new Uint8Array([0, 255, 128, 10]), "bytes");
    equal((await store.read("empty"))!.data, new Uint8Array(), "empty bytes");
    equal((await store.read("text"))!.data, '"grüße 🎄 \\u0000"', "text");
  },

  async "keeps unusual keys apart"(store) {
    const keys = ["", "a", "a\0", "a\0b", "\"a\"", "ä", "😀", "' OR 1=1 --"];
    for (const [i, key] of keys.entries()) await store.write(record(key, { data: `${i}` }), noLimit);
    equal(await sortedKeys(store), [...keys].sort(), "keys");
    for (const [i, key] of keys.entries()) {
      const stored = (await store.read(key))!;
      equal([stored.key, stored.data], [key, `${i}`], `record of ${JSON.stringify(key)}`);
    }
    await store.remove("a\0b");
    equal(await sortedKeys(store), keys.filter((key) => key !== "a\0b").sort(), "keys after remove");
  },

  async "replaces a record completely"(store) {
    await store.write(record("a", { etag: '"1"', expiresAt: T0 + 5 }), noLimit);
    await store.write(record("a", { data: "2" }), noLimit);
    const { data, etag, expiresAt } = (await store.read("a"))!;
    equal({ data, etag, expiresAt }, { data: "2", etag: null, expiresAt: null }, "record");
    equal(await sortedKeys(store), ["a"], "keys");
  },

  async "leaves expired records out of keys, from the exact expiry time on"(store) {
    await store.write(record("short", { expiresAt: T0 + 10 }), noLimit);
    await store.write(record("forever"), noLimit);
    equal(await sortedKeys(store, T0 + 9), ["forever", "short"], "before expiry");
    equal(await sortedKeys(store, T0 + 10), ["forever"], "at expiry");
  },

  async "removes expired records on write and on clean-up"(store) {
    await store.write(record("a", { expiresAt: T0 + 10 }), noLimit);
    await store.write(record("b", { expiresAt: T0 + 20 }), noLimit);
    await store.write(record("c"), { ...noLimit, now: T0 + 10 });
    equal(await store.read("a"), undefined, "expired on write");
    equal((await store.read("b")) !== undefined, true, "b still there");
    await store.cleanUp({ ...noLimit, now: T0 + 20 });
    equal(await store.read("b"), undefined, "expired on clean-up");
  },

  async "removes the least recently used records beyond the limit"(store) {
    const limits = { ...noLimit, maxEntries: 2 };
    await store.write(record("a", { usedAt: 1 }), limits);
    await store.write(record("b", { usedAt: 2 }), limits);
    await store.markUsed("a", 3);
    await store.write(record("c", { usedAt: 4 }), limits);
    equal(await sortedKeys(store), ["a", "c"], "keys");
    await store.cleanUp({ ...noLimit, maxEntries: 1 });
    equal(await sortedKeys(store), ["c"], "keys after lowering the limit");
  },

  async "removes the least recently used records beyond the size limit"(store) {
    const limits = { ...noLimit, maxSize: 100 };
    const write = (key: string, size: number, usedAt: number) =>
      store.write(record(key, { size, usedAt }), limits);
    await write("a", 40, 1);
    await write("b", 40, 2);
    await write("c", 20, 3);
    equal(await sortedKeys(store), ["a", "b", "c"], "exactly at the limit");
    await store.markUsed("a", 4);
    await write("c", 30, 5);
    equal(await sortedKeys(store), ["a", "c"], "after an entry grew");
    await write("c", 10, 6);
    await write("d", 50, 7);
    equal(await sortedKeys(store), ["a", "c", "d"], "after an entry shrank");
    await store.remove("a");
    await write("e", 40, 8);
    equal(await sortedKeys(store), ["c", "d", "e"], "after a removal");
    await store.clear();
    await Promise.all([write("f", 90, 9), write("g", 10, 10), write("f", 80, 11), write("h", 10, 12)]);
    equal(await sortedKeys(store), ["f", "g", "h"], "after a clear, with overlapping writes");
    await store.cleanUp({ ...limits, maxSize: 95 });
    equal(await sortedKeys(store), ["f", "h"], "after lowering the limit");
  },

  async "expired records free their size"(store) {
    const limits = { ...noLimit, maxSize: 100 };
    await store.write(record("a", { size: 60, usedAt: 2, expiresAt: T0 + 10 }), limits);
    await store.write(record("b", { size: 40, usedAt: 1 }), limits);
    await store.write(record("c", { size: 60, usedAt: 3 }), { ...limits, now: T0 + 10 });
    equal(await sortedKeys(store), ["b", "c"], "keys");
  },

  async "renews only what is there, current and unchanged"(store) {
    const expiresAt = T0 + 100;
    await store.write(record("a", { etag: '"1"', expiresAt: T0 + 10 }), noLimit);
    equal(await store.renew("a", renewal({ now: T0 + 5, expiresAt, etag: '"2"' })), false, "other ETag");
    equal(await store.renew("missing", renewal({ expiresAt })), false, "missing");
    equal(await store.renew("a", renewal({ now: T0 + 5, expiresAt, etag: '"1"' })), true, "same ETag");
    const { data, updatedAt, expiresAt: renewedUntil } = (await store.read("a"))!;
    equal({ data, updatedAt, renewedUntil }, { data: '"a"', updatedAt: T0 + 5, renewedUntil: expiresAt }, "renewed");
    equal(await store.renew("a", renewal({ now: expiresAt })), false, "expired");
    equal(await store.renew("a", renewal({ now: T0 + 6 })), true, "without ETag");
  },

  async "removes and clears"(store) {
    for (const key of ["a", "b", "c"]) await store.write(record(key), noLimit);
    await store.remove("a");
    await store.remove("missing");
    equal(await sortedKeys(store), ["b", "c"], "after remove");
    await store.clear();
    equal(await sortedKeys(store), [], "after clear");
  },

  async "applies overlapping calls in the order they were made"(store) {
    const writes = Array.from({ length: 50 }, (_, i) =>
      store.write(record("counter", { data: String(i) }), noLimit),
    );
    const read = store.read("counter");
    const removed = store.remove("counter");
    const afterRemove = store.read("counter");
    await Promise.all([...writes, removed]);
    equal((await read)?.data, "49", "read after all writes");
    equal(await afterRemove, undefined, "read after remove");
  },

  async "stays within the limit under many overlapping writes"(store) {
    const limits = { ...noLimit, maxEntries: 20 };
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => store.write(record(`k${i}`, { usedAt: i }), limits)),
    );
    const expected = Array.from({ length: 20 }, (_, i) => `k${80 + i}`).sort();
    equal(await sortedKeys(store), expected, "keys");
  },
};
