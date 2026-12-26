/** Larger groups gain little, and every group that is done shows that the storage still answers. */
const MAX_GROUP_SIZE = 100;

interface WaitingWrite<W> {
  write: W;
  resolve(): void;
  reject(error: unknown): void;
}

/**
 * Stores writes in groups, because one transaction for many writes is much faster than one for each.
 *
 * A write alone is stored at once. Writes that are made meanwhile wait for it and then go together.
 * The writes of a group succeed or fail together.
 */
export class GroupedWrites<W> {
  readonly #store: (writes: W[]) => Promise<void>;
  #waiting: WaitingWrite<W>[] = [];
  #groupsInProgress = 0;

  constructor(store: (writes: W[]) => Promise<void>) {
    this.#store = store;
  }

  add(write: W): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#waiting.push({ write, resolve, reject });
      if (this.#groupsInProgress === 0) this.flush();
    });
  }

  /** Hand waiting writes to the store now. Any other call has to do so first, to take effect after them. */
  flush(): void {
    while (this.#waiting.length > 0) void this.#storeGroup(this.#waiting.splice(0, MAX_GROUP_SIZE));
  }

  async #storeGroup(group: WaitingWrite<W>[]): Promise<void> {
    this.#groupsInProgress += 1;
    try {
      await this.#store(group.map(({ write }) => write));
      for (const { resolve } of group) resolve();
    } catch (error) {
      for (const { reject } of group) reject(error);
    }
    this.#groupsInProgress -= 1;
    if (this.#groupsInProgress === 0) this.flush();
  }
}
