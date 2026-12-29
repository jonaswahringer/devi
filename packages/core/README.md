# @devi-cache/core

The part of [devi](https://github.com/jonaswahringer/devi) that is the same on every platform:
the cache interface, lifetimes, limits and refreshing with ETags. No dependencies.

It has no storage of its own. Install it together with a platform package:

```bash
npm install @devi-cache/core @devi-cache/web     # browsers
npm install @devi-cache/core @devi-cache/mobile  # Expo apps, see its README
```

## Read and write

```ts
import { createDevi } from "@devi-cache/web"; // in Expo apps: "@devi-cache/mobile"

const devi = createDevi();

await devi.set("user:1", { name: "Ada" }, { ttl: 60_000 });

const entry = await devi.get<User>("user:1");
entry?.value; // { name: "Ada" }
```

Values can be anything JSON can express, or a `Uint8Array`.

Keep single JSON values small, for example one entry per page of a feed: turning 5 MB of text into objects
takes about 5 ms on a fast computer and over 20 ms on a slow one, and nothing else happens meanwhile.
Above 1 MB, devi warns in the console during development. The total size of the cache does not matter for this.

`createDevi` returns a `Devi`:

| Method | What it does |
|--------|--------------|
| `get(key)` | The `DeviEntry`: `key`, `value`, `etag`, `updatedAt`, `expiresAt`. `undefined` if missing or expired |
| `set(key, value, options?)` | Replaces the entry. `SetOptions`: `ttl`, `etag`, `startedAt` |
| `renew(key, options?)` | Restarts the lifetime, keeps the value. `RenewOptions`: `ttl`, `etag` (only if it still matches), `startedAt`. `false` if there was nothing to renew |
| `delete(key)`, `clear()` | Remove one entry, or all. If they fail, the data may still be on the device: try again |
| `keys()`, `size()` | Entries that have not expired |
| `reportCacheError(error)` | For your own code that goes on without the cache: passes the error to `onCacheError` |
| `close()` | Releases the database. Later calls fail. In browsers, a storage that does not answer is ended after half a second, and calls that still wait for it are lost. Call it for every instance you stop using, for example after the user signed out |

`DeviOptions`, for every platform's `createDevi`:

| Option | Default | |
|--------|---------|---|
| `name` | `"default"` | Database name. Different names never share entries, for example one per signed-in user |
| `ttl` | `Infinity` | Default lifetime in milliseconds (`TtlOptions`) |
| `maxEntries` | `1000` | Beyond this, the least recently used entries are removed |
| `maxSize` | `50_000_000` | The same for the size in bytes (50 MB). Approximate: a character of text counts as one byte. A single value that is larger is refused with the code `quota` |
| `version` | `1` | Version of your data, a whole number. Raise it when stored values change their shape or meaning: devi ignores entries of any other version and removes them on the next start |
| `serializer` | `JSON` | A `DeviSerializer` with `stringify` and `parse`, such as `superjson` |
| `onCacheError` | `console.warn` | Called when the cache failed and the app went on without it, see [Errors](#errors) |

Everything is stored on disk, and devi does not encrypt. Keep secrets out of it.

### Throw away stored values

| What | How |
|------|-----|
| Everything, with a new release of your app | Raise `version`. Do so when the shape or the meaning of your values changes |
| One kind of value, with a new release | Change its key, for example `countries:v2` |
| One entry, or all of them, while the app runs | `devi.delete(key)`, `devi.clear()` |

A tab that is already open changes over once it is reloaded. Don't raise `version` with every release:
all users would start with an empty cache, and `refresh` replaces outdated values anyway.

## Refresh with ETags

`refresh` loads the current value and stores it. With `etagFetch`, the server can answer
`304 Not Modified` instead of sending the same value again.

```ts
import { etagFetch, refresh } from "@devi-cache/core";

const cached = await devi.get<Feed>("feed");
if (cached) show(cached.value); // at once

show(await refresh(devi, "feed", etagFetch<Feed>("/api/feed"))); // then current
```

| The server answers | The cache | `refresh` |
|--------------------|-----------|-----------|
| 200 | stores value and ETag together | resolves to the new value |
| 304 | keeps the value and restarts its lifetime, also if it expired during the request | resolves to the cached value |
| anything else | stays as it is | throws a `DeviHttpError` with `status` and `response` |

- `RefreshOptions`: `ttl`, `signal`, `schema`, `onCacheError`.
- `schema` (`Schema`) says what the value looks like, with Zod, Valibot or any other library that follows
  [Standard Schema](https://standardschema.dev). A stored value that does not fit, for example after an
  app update, counts as missing. It has to describe the value after JSON, where a `Date` is text, and
  must not contain asynchronous checks.
  `devi.get` does not check anything.
- After `signal` is aborted, no write starts. One that has already started may still finish.
- An outdated answer is returned, but not stored: if the entry was deleted, cleared or set by a later
  request while this one was running, that stays. This also holds between tabs.
  So after `clear()`, a request that is still running can't bring the data of the last user back.
- If the cache itself fails or does not answer in time, the fetched value is returned anyway, and the
  `onCacheError` of the devi instance is told. Pass `onCacheError` to `refresh` to handle it there instead.
- `EtagFetchOptions` are the options of `fetch`, plus `parse(response)` for anything other than JSON.
- **Another origin:** the server has to allow the request header `If-None-Match`
  (`Access-Control-Allow-Headers`) and expose the response header `ETag`
  (`Access-Control-Expose-Headers`). Without the second one, every answer is a full 200.

### Your own fetcher

A `Fetcher` is a function that gets a `FetchContext` (`cached`, `etag`, `signal`) and returns
a `FetchResult`: the plain value, `fresh(value, { etag })` (`Fresh`) or `notModified()` (`NotModified`).

```ts
import { fresh, notModified, refresh } from "@devi-cache/core";

await refresh(devi, "user:1", async ({ etag, signal }) => {
  const answer = await api.user(1, { knownVersion: etag, signal });
  return answer.unchanged ? notModified() : fresh(answer.user, { etag: answer.version });
});
```

If you load a value without `refresh`, pass the time the request started, for the same protection
against outdated answers: `devi.set(key, value, { startedAt })`.

## Without a query library

devi stores values and refreshes them once. When to load, and what to show meanwhile, is up to your app or
to a library such as TanStack Query.

**devi makes sure that**

- stored values can be read without a network, as soon as your app and devi have loaded;
- a failed `refresh` leaves the stored value as it is, and rejects with the error;
- a failing cache does not stop a `refresh`;
- reading an entry gives `undefined` if it is missing, expired or from another `version` of your app;
- with a `schema`, `refresh` also ignores a stored value that does not fit;
- an answer that is older than the stored value, or than a `delete` or `clear`, is not stored. The
  `refresh` that asked for it still returns it.

**Your app has to**

| Task | With `@devi-cache/react-query` | Without |
|------|--------------------------|---------|
| Show the stored value first, and keep it if loading fails | done | your code |
| Try again after a failure, and when the device is online again | TanStack Query | your code |
| Share one request between several callers | TanStack Query | your code |
| Give up on a request that never gets an answer | your fetcher | your code |
| Tell the user about errors | your code | your code |

[`localFirst.ts`](https://github.com/jonaswahringer/devi/blob/main/usage/standalone/localFirst.ts) does all of
this for browsers in about 130 lines, and is tested during outages. Copy it and change what you need. In Expo
apps, replace the `online` event, for example with `@react-native-community/netinfo`.

## Errors

Failed cache calls reject with a `DeviError`. Its `code` is a `DeviErrorCode`:

| Code | Meaning |
|------|---------|
| `closed` | `close()` was called before |
| `unavailable` | No storage in this environment, for example during server rendering or because a [security policy](https://github.com/jonaswahringer/devi/tree/main/packages/web#content-security-policy) forbids it. devi does not try again until the app starts anew |
| `quota` | No space left on the device, or the value is larger than `maxSize`. The old entry is still there |
| `timeout` | The storage has not answered for half a second. Until it does, calls fail at once. `delete` and `clear` still take effect then; a `set` that timed out may |
| `storage` | Anything else. `cause` has the original error |

### Problems in production

A failing cache does not stop your app: `refresh` and `useLocalFirstQuery` go on with the network.
To hear about it, pass `onCacheError` where you create devi, for example with an error tracker:

```ts
const devi = createDevi({
  onCacheError: (error) => errorTracker.capture(error, { code: error.code }),
});
```

- A problem that lasts is reported once, and again if it comes back after the cache worked.
- Errors of your own calls, such as `devi.get`, are thrown and not reported here.
- devi itself sends nothing anywhere.

`@devi-cache/core/internal` is for the other devi packages only and can change in any release.
