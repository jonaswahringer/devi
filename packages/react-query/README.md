# @devi/react-query

Shows data from the [devi](https://github.com/jonaswahringer/devi) cache at once and refreshes it
with [TanStack Query](https://tanstack.com/query).

```bash
npm install @devi/core @devi/web @devi/react @devi/react-query @tanstack/react-query
```

In Expo apps, install `@devi/mobile` instead of `@devi/web`.

## Use

Put `DeviProvider` next to your `QueryClientProvider`, then use `useLocalFirstQuery` like `useQuery`:

```tsx
import { etagFetch } from "@devi/core";
import { useLocalFirstQuery } from "@devi/react-query";

function Feed() {
  const { data, isFetching, error } = useLocalFirstQuery({
    queryKey: ["feed"],
    queryFn: etagFetch<Post[]>("/api/feed"),
    staleTime: 30_000,
  });

  if (!data) return error ? <LoadingFailed /> : <Loading />;
  return <Posts posts={data} isRefreshing={isFetching} />;
}
```

1. The cached value is shown, also after a reload.
2. If it is older than `staleTime`, the request starts, with the ETag of the cached value.
3. A 304 keeps the value on screen. A 200 replaces it, on screen and in the cache.

If the request fails, the cached value stays on screen and `error` is set.

`queryFn` can be any function that loads the value. With `etagFetch` the server doesn't have to send
the same value twice; for other clients see "Your own fetcher" in
[`@devi/core`](https://github.com/jonaswahringer/devi/tree/main/packages/core#readme).

## Options

`LocalFirstQueryOptions` are the options of `useQuery`, with these differences:

| Option | Default | |
|--------|---------|---|
| `ttl` | that of the devi instance | How long the entry may be shown, in milliseconds |
| `retention` | `"persistent"` | `"session"` keeps the entry in memory only |
| `cacheKey` | derived from `queryKey` | Key of the entry in devi |
| `enabled` | `true` | `false` stops the request. A cached value is shown anyway |

`staleTime` decides when to ask the server again, `ttl` how long a value may be shown at all.
`initialData` and `persister` are not available, because the cache takes their place.

## Sign out

A request that is still running would write its result into the cleared cache, so cancel it first:

```ts
await queryClient.cancelQueries();
queryClient.clear();
await devi.clear();
```
