/**
 * The part of `expo-sqlite` that this package uses. It stands in for the real types,
 * because installing them would pull in Expo and React Native.
 * `bun run test:consumers` checks the package against the real ones.
 */
declare module "expo-sqlite" {
  import type { SqliteDatabase } from "./sqliteStore.ts";

  export function openDatabaseAsync(
    databaseName: string,
    options?: { useNewConnection?: boolean },
    directory?: string,
  ): Promise<SqliteDatabase>;
}
