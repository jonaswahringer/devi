/**
 * What every platform's store has to do. Each function gets an empty store and throws if
 * it misbehaves. It has no dependencies, so it also runs inside a real browser.
 */
import type { Renewal, Store, StoredRecord } from "../../packages/core/src/store.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const T0 = 1_000_000;
const VERSION = 1;
const noLimit = { now: T0, maxEntries: 1000, maxSize: 1_000_000 };

function record(key: string, fields: Partial<StoredRecord> = {}): StoredRecord {
  const defaults = { etag: null, updatedAt: T0, expiresAt: null, usedAt: T0, startedAt: T0, version: VERSION };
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
  return { now, startedAt: now, usedAt: now, expiresAt: null, version: VERSION, ...fields };
}

async function sortedKeys(store: Store, now = T0): Promise<string[]> {
  return (await store.keys(now, VERSION)).sort();
}

export const storeContract: Record<string, (store: Store) => Promise<void>> = {
  async "reads back every field"(store) {
    const full = record("a", { etag: 'W/"1"', expiresAt: T0 + 5, usedAt: T0 + 1, startedAt: T0 - 0.5, size: 7 });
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
    await store.remove("a\0b", T0, T0);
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
    await store.cleanUp({ ...noLimit, now: T0 + 20 }, VERSION);
    equal(await store.read("b"), undefined, "expired on clean-up");
  },

  async "removes the least recently used records beyond the limit"(store) {
    const limits = { ...noLimit, maxEntries: 2 };
    await store.write(record("a", { usedAt: 1 }), limits);
    await store.write(record("b", { usedAt: 2 }), limits);
    await store.markUsed("a", 3);
    await store.write(record("c", { usedAt: 4 }), limits);
    equal(await sortedKeys(store), ["a", "c"], "keys");
    await store.cleanUp({ ...noLimit, maxEntries: 1 }, VERSION);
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
    await store.remove("a", T0, T0);
    await write("e", 40, 8);
    equal(await sortedKeys(store), ["c", "d", "e"], "after a removal");
    await store.clear(T0, T0);
    await Promise.all([write("f", 90, 9), write("g", 10, 10), write("f", 80, 11), write("h", 10, 12)]);
    equal(await sortedKeys(store), ["f", "g", "h"], "after a clear, with overlapping writes");
    await store.cleanUp({ ...limits, maxSize: 95 }, VERSION);
    equal(await sortedKeys(store), ["f", "h"], "after lowering the limit");
  },

  async "expired records free their size"(store) {
    const limits = { ...noLimit, maxSize: 100 };
    await store.write(record("a", { size: 60, usedAt: 2, expiresAt: T0 + 10 }), limits);
    await store.write(record("b", { size: 40, usedAt: 1 }), limits);
    await store.write(record("c", { size: 60, usedAt: 3 }), { ...limits, now: T0 + 10 });
    equal(await sortedKeys(store), ["b", "c"], "keys");
  },

  async "keeps versions apart, and removes the others on clean-up"(store) {
    const other = (key: string, version: number) =>
      store.write(record(key, { version, etag: '"1"', size: 40 }), noLimit);
    await other("older", VERSION - 1);
    await other("newer", VERSION + 1);
    await store.write(record("mine"), noLimit);
    equal((await store.read("older"))!.version, VERSION - 1, "version");
    equal(await sortedKeys(store), ["mine"], "keys");
    equal(await store.renew("older", renewal({})), false, "renew");
    await store.cleanUp(noLimit, VERSION);
    equal(await store.read("older"), undefined, "older");
    equal(await store.read("newer"), undefined, "newer");
    equal((await store.read("mine")) !== undefined, true, "mine");
    await store.write(record("large", { size: 99 }), { ...noLimit, maxSize: 100 });
    equal(await sortedKeys(store), ["large", "mine"], "their size is free again");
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

  async "renews what expired during the request, but not what a later one wrote"(store) {
    const late = renewal({ startedAt: T0 + 5, now: T0 + 20, expiresAt: T0 + 100 });
    await store.write(record("expired", { expiresAt: T0 + 10 }), noLimit);
    equal(await store.renew("expired", late), true, "expired meanwhile");
    equal((await store.read("expired"))!.expiresAt, T0 + 100, "lifetime");
    await store.write(record("changed", { startedAt: T0 + 6, expiresAt: T0 + 50 }), noLimit);
    equal(await store.renew("changed", late), false, "written meanwhile");
    equal((await store.read("changed"))!.expiresAt, T0 + 50, "lifetime of the later value");
  },

  async "an answer from before a renewal does not replace the renewed entry"(store) {
    await store.write(record("a", { data: "confirmed", startedAt: T0 - 30 }), noLimit);
    equal(await store.renew("a", renewal({ startedAt: T0 - 10 })), true, "renewed");
    await store.write(record("a", { data: "older", startedAt: T0 - 20 }), noLimit, true);
    equal((await store.read("a"))!.data, "confirmed", "data");
  },

  async "removes and clears"(store) {
    for (const key of ["a", "b", "c"]) await store.write(record(key), noLimit);
    await store.remove("a", T0, T0);
    await store.remove("missing", T0, T0);
    equal(await sortedKeys(store), ["b", "c"], "after remove");
    await store.clear(T0, T0);
    equal(await sortedKeys(store), [], "after clear");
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
    await store.remove("a", T0 - 10, T0);
    await answer("a", T0 - 20);
    await answer("b", T0 - 20);
    equal(await sortedKeys(store), ["b"], "after removing a");
    await store.clear(T0 - 10, T0);
    await answer("a", T0 - 20);
    await answer("never seen", T0 - 10.001);
    await answer("same time in another tab", T0 - 10);
    equal(await sortedKeys(store), [], "after clear");
    await answer("a", T0 - 9.999);
    equal(await sortedKeys(store), ["a"], "request after clear");
  },

  async "a removal that arrives late leaves alone what came after it"(store) {
    for (const key of ["a", "b"]) {
      await store.write(record(key, { startedAt: T0 - 20 }), noLimit);
      await store.write(record(`${key} later`, { startedAt: T0 - 5 }), noLimit);
    }
    await store.remove("a", T0 - 10, T0);
    await store.remove("a later", T0 - 10, T0);
    equal(await sortedKeys(store), ["a later", "b", "b later"], "after remove");
    await store.clear(T0 - 10, T0);
    equal(await sortedKeys(store), ["a later", "b later"], "after clear");
  },

  async "a removal that arrives late does not forget a newer one"(store) {
    await store.remove("a", T0 - 5, T0);
    await store.remove("a", T0 - 20, T0);
    await store.clear(T0 - 20, T0);
    await store.write(record("a", { startedAt: T0 - 10 }), noLimit, true);
    equal(await sortedKeys(store), [], "after a newer remove");
    await store.clear(T0 - 5, T0);
    await store.clear(T0 - 20, T0);
    await store.write(record("b", { startedAt: T0 - 10 }), noLimit, true);
    equal(await sortedKeys(store), [], "after a newer clear");
  },

  async "a removal takes everything if the clock was set back since"(store) {
    await store.write(record("a", { startedAt: T0 + DAY_MS }), noLimit);
    await store.write(record("b", { startedAt: T0 + DAY_MS }), noLimit);
    await store.remove("a", T0, T0);
    equal(await sortedKeys(store), ["b"], "after remove");
    await store.clear(T0, T0);
    equal(await sortedKeys(store), [], "after clear");
    await store.clear(T0 + DAY_MS, T0 + DAY_MS);
    await store.clear(T0, T0);
    await store.write(record("a", { startedAt: T0 - 1 }), noLimit, true);
    equal(await sortedKeys(store), [], "the removal counts, too");
  },

  async "forgets removals after a day, and ignores times from before the clock was set back"(store) {
    await store.remove("a", T0, T0);
    await store.remove("b", T0 + DAY_MS, T0 + DAY_MS);
    await store.write(record("a", { startedAt: T0 - 1 }), noLimit, true);
    await store.write(record("b", { startedAt: T0 - 1 }), noLimit, true);
    equal(await sortedKeys(store), ["a", "b"], "keys");
  },

  async "applies overlapping calls in the order they were made"(store) {
    const writes = Array.from({ length: 50 }, (_, i) =>
      store.write(record("counter", { data: String(i) }), noLimit),
    );
    const read = store.read("counter");
    const removed = store.remove("counter", T0, T0);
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
      store.remove("b", T0 - 15, T0),
      answer("b", "too late", T0 - 20),
      answer("c", "third", T0 - 5),
    ]);
    equal((await store.read("a"))!.data, "second request", "a");
    equal(await sortedKeys(store), ["a", "busy", "c"], "keys");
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
