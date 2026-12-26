# Changelog

All packages share one version. Until 1.0.0, a minor version can contain breaking changes.

## 0.1.0 (not released)

First version that stores anything. Before, reads and writes did nothing.

### Added

- `@devi/web`: storage in IndexedDB, in a worker, shared between tabs. The worker is part of the package,
  so there is no file to serve. A Content Security Policy has to allow it with `worker-src blob:`.
- `@devi/mobile`: storage in SQLite for Expo apps, without web code.
- Lifetimes (`ttl`) and entries that never touch the disk (`retention: "session"`).
- Limits for the number of entries (`maxEntries`, 1000) and their size (`maxSize`, 50 MB). The least
  recently used entries go first.
- `schema` in `useLocalFirstQuery` (required) and `refresh`: a stored value that does not fit, for
  example after an app update, is loaded again.
- During development, a warning for JSON values above 1 MB, which can briefly freeze an app.
- `version` in `createDevi`: raise it to leave stored values of an older app version behind.
- `refresh` and `etagFetch`: ask the server with the ETag of the cached value and handle 304 and 200.
- `DeviError` with a code for every way the cache can fail, and `onCacheError` in `createDevi` to hear
  about failures that the app went on without.
- A storage that does not answer never blocks an app: calls fail with the code `timeout` after half
  a second, and requests go out without the cache.
- A lost database connection or worker is replaced without a reload.
- An answer that arrives after `delete`, `clear` or the answer to a later request is not stored,
  also between tabs. For values loaded without `refresh`, there is `startedAt` in `set`.
- Expired `session` entries leave the memory on their own.
- A guide and a tested example for using devi without a query library, also during outages.

### Changed from the unreleased code

- `createDevi` comes from the platform package, no longer from `@devi/core`.
- `set(key, value, options)` takes the value itself. Serializing and bookkeeping are up to devi.
- `DeviProvider` takes the instance as `devi`. The global functions `get`, `set`, `del` and so on are
  gone, because they shared one instance between all requests on a server. Use `useDevi`.
- `useLocalFirstQuery` takes one options object like `useQuery`. It replaces `read`, `deviQueryFn`,
  `deviQueryFnSimple` and `fetchWithEtag`.
- Fetchers return `fresh(value, { etag })` or `notModified()`. Plain objects with a field called `data`
  or `notModified` are normal values now.

### Fixed

- The cached value no longer disappears when the request fails.
- `staleTime` also holds after a reload.
