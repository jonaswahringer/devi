import type { Devi, DeviOptions } from "@devi-cache/core";
import { createCache } from "@devi-cache/core/internal";
import { openDatabaseAsync } from "expo-sqlite";
import { SqliteStore } from "./sqliteStore.ts";

export interface MobileDeviOptions extends DeviOptions {
  /**
   * Folder of the database file. Default: the `expo-sqlite` default, which is part of device backups.
   * Pass the app's cache folder if the system may delete the data when space runs low.
   */
  directory?: string;
}

/**
 * A devi instance for Expo apps, stored in SQLite.
 *
 * Nothing is opened before the first call, so this is safe at module level.
 */
export function createDevi(options: MobileDeviOptions = {}): Devi {
  const { name = "default", directory, ...policy } = options;
  return createCache({
    ...policy,
    openStore: async () => {
      // A connection of its own: closing devi must not close one the app uses.
      const database = await openDatabaseAsync(
        `devi-${name}.db`,
        { useNewConnection: true },
        directory,
      );
      return SqliteStore.open(database);
    },
  });
}
