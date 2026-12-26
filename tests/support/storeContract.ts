/**
 * What every platform's store has to do. Each function gets an empty store and throws if
 * it misbehaves. It has no dependencies, so it also runs inside a real browser.
 */
import type { Store, StoredRecord } from "../../packages/core/src/store.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const T0 = 1_000_000;
const noLimit = { now: T0, maxEntries: 1000 };

function record(key: string, fields: Partial<StoredRecord> = {}): StoredRecord {
  const defaults = { etag: null, updatedAt: T0, expiresAt: null, usedAt: T0, startedAt: T0 };
  return { key, data: `"${key}"`, ...defaults, ...fields };
}

function equal(actual: unknown, expected: unknown, what: string): void {
  const show = (value: unknown) =>
    JSON.stringify(value, (_, v) => (v instanceof Uint8Array ? { bytes: [...v] } : (v ?? null)));
  if (show(actual) !== show(expected)) {
    throw new Error(`${what}: expected ${show(expected)}, got ${show(actual)}`);
  }
}

async function sortedKeys(store: Store, now = T0): Promise<string[]> {
  return (await store.keys(now)).sort();
}

export const storeContract: Record<string, (store: Store) => Promise<void>> = {
  async "reads back every field"(store) {
    const full = record("a", { etag: 'W/"1"', expiresAt: T0 + 5, usedAt: T0 + 1, startedAt: T0 - 0.5 });
    await store.write(full, noLimit);
    const { key, data, etag, updatedAt, expiresAt, usedAt, startedAt } = (await store.read("a"))!;
    equal({ key, data, etag, updatedAt, expiresAt, usedAt, startedAt }, full, "record");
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

  async "replaces a record completely"(store) {
    await store.write(record("a", { etag: '"1"', expiresAt: T0 + 5 }), noLimit);
    await store.write(record("a", { data: "2" }), noLimit);
    const { data, etag, expiresAt } = (await store.read("a"))!;
    equal({ data, etag, expiresAt }, { data: "2", etag: null, expiresAt: null }, "record");
    equal(await store.keys(T0), ["a"], "keys");
  },

  async "leaves expired records out of keys, from the exact expiry time on"(store) {
    await store.write(record("short", { expiresAt: T0 + 10 }), noLimit);
    await store.write(record("forever"), noLimit);
    equal(await sortedKeys(store, T0 + 9), ["forever", "short"], "before expiry");
    equal(await sortedKeys(store, T0 + 10), ["forever"], "at expiry");
  },

  async "removes expired records on write and on prune"(store) {
    await store.write(record("a", { expiresAt: T0 + 10 }), noLimit);
    await store.write(record("b", { expiresAt: T0 + 20 }), noLimit);
    await store.write(record("c"), { now: T0 + 10, maxEntries: 1000 });
    equal(await store.read("a"), undefined, "expired on write");
    equal((await store.read("b")) !== undefined, true, "b still there");
    await store.prune({ now: T0 + 20, maxEntries: 1000 });
    equal(await store.read("b"), undefined, "expired on prune");
  },

  async "removes the least recently used records beyond the limit"(store) {
    const limits = { now: T0, maxEntries: 2 };
    await store.write(record("a", { usedAt: 1 }), limits);
    await store.write(record("b", { usedAt: 2 }), limits);
    await store.markUsed("a", 3);
    await store.write(record("c", { usedAt: 4 }), limits);
    equal(await sortedKeys(store), ["a", "c"], "keys");
    await store.prune({ now: T0, maxEntries: 1 });
    equal(await sortedKeys(store), ["c"], "keys after lowering the limit");
  },

  async "renews only what is there, current and unchanged"(store) {
    const expiresAt = T0 + 100;
    await store.write(record("a", { etag: '"1"', expiresAt: T0 + 10 }), noLimit);
    equal(await store.renew("a", { now: T0 + 5, expiresAt, etag: '"2"' }), false, "other ETag");
    equal(await store.renew("missing", { now: T0, expiresAt }), false, "missing");
    equal(await store.renew("a", { now: T0 + 5, expiresAt, etag: '"1"' }), true, "same ETag");
    const { data, updatedAt, expiresAt: renewedUntil } = (await store.read("a"))!;
    equal({ data, updatedAt, renewedUntil }, { data: '"a"', updatedAt: T0 + 5, renewedUntil: expiresAt }, "renewed");
    equal(await store.renew("a", { now: expiresAt, expiresAt: null }), false, "expired");
    equal(await store.renew("a", { now: T0 + 6, expiresAt: null }), true, "without ETag");
  },

  async "removes and clears"(store) {
    for (const key of ["a", "b", "c"]) await store.write(record(key), noLimit);
    await store.remove("a");
    await store.remove("missing");
    equal(await sortedKeys(store), ["b", "c"], "after remove");
    await store.clear(T0);
    equal(await store.keys(T0), [], "after clear");
  },

  async "an outdated answer does not replace a later one"(store) {
    const answer = (data: string, startedAt: number) =>
      store.write(record("a", { data, startedAt }), noLimit, true);
    await answer("second request", T0 - 10);
    await answer("first request", T0 - 20);
    equal((await store.read("a"))!.data, "second request", "after the late answer");
    await answer("third request", T0 - 5);
    equal((await store.read("a"))!.data, "third request", "after a newer answer");
    await store.write(record("a", { data: "set by hand", startedAt: T0 - 20 }), noLimit);
    equal((await store.read("a"))!.data, "set by hand", "without the condition");
  },

  async "an outdated answer does not bring back what was removed"(store) {
    const answer = (key: string, startedAt: number) =>
      store.write(record(key, { startedAt }), noLimit, true);
    await store.remove("a", T0 - 10);
    await answer("a", T0 - 20);
    await answer("b", T0 - 20);
    equal(await sortedKeys(store), ["b"], "after removing a");
    await store.clear(T0 - 10);
    await answer("a", T0 - 20);
    await answer("never seen", T0 - 10.001);
    await answer("same time in another tab", T0 - 10);
    equal(await store.keys(T0), [], "after clear");
    await answer("a", T0 - 9.999);
    equal(await store.keys(T0), ["a"], "request after clear");
  },

  async "removing without a time does not count as a removal"(store) {
    await store.remove("a");
    await store.write(record("a", { startedAt: 0 }), noLimit, true);
    equal(await store.keys(T0), ["a"], "keys");
  },

  async "forgets removals after a day, and ignores times from before the clock was set back"(store) {
    await store.remove("a", T0);
    await store.remove("b", T0 + DAY_MS);
    await store.write(record("a", { startedAt: T0 - 1 }), noLimit, true);
    await store.write(record("b", { startedAt: T0 - 1 }), noLimit, true);
    equal(await sortedKeys(store), ["a", "b"], "keys");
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

  async "overlapping writes count as outdated or not one by one"(store) {
    const answer = (key: string, data: string, startedAt: number) =>
      store.write(record(key, { data, startedAt }), noLimit, true);
    await Promise.all([
      answer("busy", "stored on its own", T0 - 50),
      answer("a", "second request", T0 - 10),
      answer("a", "first request", T0 - 20),
      answer("b", "kept", T0 - 20),
      store.remove("b", T0 - 15),
      answer("b", "too late", T0 - 20),
      answer("c", "third", T0 - 5),
    ]);
    equal((await store.read("a"))!.data, "second request", "a");
    equal(await sortedKeys(store), ["a", "busy", "c"], "keys");
  },

  async "stays within the limit under many overlapping writes"(store) {
    const limits = { now: T0, maxEntries: 20 };
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => store.write(record(`k${i}`, { usedAt: i }), limits)),
    );
    const expected = Array.from({ length: 20 }, (_, i) => `k${80 + i}`).sort();
    equal(await sortedKeys(store), expected, "keys");
  },
};
