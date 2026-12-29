import type { Limits, StoredRecord } from "@devi-cache/core/internal";
import { done, forEach } from "./idbRequest.ts";

const DETAILS = "details";
const VALUES = "values";
const TOTALS = "totals";
const BY_EXPIRY = "byExpiry";
const BY_USE = "byUse";
const BY_VERSION = "byVersion";
const SIZE = "size";

/**
 * An entry without its value. The value has a place of its own, under the same key, because
 * IndexedDB only writes whole records: this way, renewing an entry does not rewrite a large value.
 */
export type EntryDetails = Omit<StoredRecord, "data">;

/**
 * The entries within one transaction: their details, their values and the size of all together.
 *
 * The total size is stored too, because IndexedDB can't add anything up. Everything that adds or
 * deletes entries goes through here, and `saveSize` belongs at the end of the transaction.
 */
export class EntryTable {
  static readonly objectStores = [DETAILS, VALUES, TOTALS];
  readonly #details: IDBObjectStore;
  readonly #values: IDBObjectStore;
  readonly #totals: IDBObjectStore;
  /** How much the total size has changed in this transaction. */
  #sizeChange = 0;
  #hasChanged = false;

  static create(database: IDBDatabase): void {
    const details = database.createObjectStore(DETAILS, { keyPath: "key" });
    // Entries without an expiry have `null` here, which IndexedDB leaves out of the index.
    details.createIndex(BY_EXPIRY, "expiresAt");
    details.createIndex(BY_USE, "usedAt");
    details.createIndex(BY_VERSION, "version");
    database.createObjectStore(VALUES);
    database.createObjectStore(TOTALS);
  }

  constructor(transaction: IDBTransaction) {
    this.#details = transaction.objectStore(DETAILS);
    this.#values = transaction.objectStore(VALUES);
    this.#totals = transaction.objectStore(TOTALS);
  }

  details(key: string): Promise<EntryDetails | undefined> {
    return done(this.#details.get(key));
  }

  value(key: string): Promise<StoredRecord["data"]> {
    return done(this.#values.get(key));
  }

  put({ data, ...details }: StoredRecord): void {
    this.#subtractSizeOf(details.key);
    this.#sizeChange += details.size;
    this.#details.put(details);
    this.#values.put(data, details.key);
  }

  /** Change details other than the size. */
  update(details: EntryDetails): void {
    this.#details.put(details);
  }

  delete(key: string): void {
    this.#subtractSizeOf(key);
    this.#deleteBoth(key);
  }

  /** Deletes all entries except those that `isKept` picks. */
  async clear(isKept: (entry: EntryDetails) => boolean): Promise<void> {
    const all = await done<EntryDetails[]>(this.#details.getAll());
    const gone = all.filter((entry) => !isKept(entry));
    if (gone.length < all.length) {
      for (const { key } of gone) this.delete(key);
      return;
    }
    this.#details.clear();
    this.#values.clear();
    this.#totals.clear();
  }

  async keys(now: number, version: number): Promise<string[]> {
    const [ofVersion, expired] = await Promise.all([
      done(this.#details.index(BY_VERSION).getAllKeys(version)),
      done(this.#details.index(BY_EXPIRY).getAllKeys(IDBKeyRange.upperBound(now))),
    ]);
    const gone = new Set(expired);
    return ofVersion.filter((key) => !gone.has(key)) as string[];
  }

  async deleteOtherVersions(version: number): Promise<void> {
    const versions = this.#details.index(BY_VERSION);
    await this.#deleteEach(versions.openCursor(IDBKeyRange.upperBound(version, true)));
    await this.#deleteEach(versions.openCursor(IDBKeyRange.lowerBound(version, true)));
  }

  async enforceLimits({ now, maxEntries, maxSize }: Limits): Promise<void> {
    await this.#deleteEach(this.#details.index(BY_EXPIRY).openCursor(IDBKeyRange.upperBound(now)));
    let [count, size] = await Promise.all([done(this.#details.count()), this.#size()]);
    if (count <= maxEntries && size <= maxSize) return;
    await this.#deleteEach(this.#details.index(BY_USE).openCursor(), (oldest) => {
      if (count <= maxEntries && size <= maxSize) return false;
      count -= 1;
      size -= oldest.size;
      return true;
    });
  }

  async saveSize(): Promise<void> {
    if (this.#hasChanged) this.#totals.put(await this.#size(), SIZE);
  }

  /** Requests are answered in order, so all changes made before are counted. */
  async #size(): Promise<number> {
    const stored = await done<number | undefined>(this.#totals.get(SIZE));
    return (stored ?? 0) + this.#sizeChange;
  }

  #subtractSizeOf(key: string): void {
    this.#hasChanged = true;
    const request: IDBRequest<EntryDetails | undefined> = this.#details.get(key);
    request.onsuccess = () => {
      this.#sizeChange -= request.result?.size ?? 0;
    };
  }

  #deleteEach(
    cursorRequest: IDBRequest<IDBCursorWithValue | null>,
    condition: (entry: EntryDetails) => boolean = () => true,
  ): Promise<void> {
    return forEach(cursorRequest, ({ value }) => {
      const entry = value as EntryDetails;
      if (!condition(entry)) return false;
      this.#hasChanged = true;
      this.#sizeChange -= entry.size;
      this.#deleteBoth(entry.key);
    });
  }

  #deleteBoth(key: string): void {
    this.#details.delete(key);
    this.#values.delete(key);
  }
}
