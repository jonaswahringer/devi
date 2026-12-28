# @devi-cache/react-query

Shows data from the [devi](https://github.com/jonaswahringer/devi) cache at once and refreshes it
with [TanStack Query](https://tanstack.com/query).

```bash
npm install @devi-cache/core @devi-cache/web @devi-cache/react @devi-cache/react-query @tanstack/react-query
```

In Expo apps, install `@devi-cache/mobile` instead of `@devi-cache/web`.

## Use

Put `DeviProvider` next to your `QueryClientProvider`, then use `useLocalFirstQuery` like `useQuery`:

```tsx
import { etagFetch } from "@devi-cache/core";
import { useLocalFirstQuery } from "@devi-cache/react-query";
import { z } from "zod";

const Post = z.object({ id: z.number(), title: z.string() });
type Post = z.infer<typeof Post>;

function Feed() {
  const { data, isFetching, error } = useLocalFirstQuery({
    queryKey: ["feed"],
    queryFn: etagFetch<Post[]>("/api/feed"),
    schema: z.array(Post),
  });

  if (!data) return error ? <LoadingFailed /> : <Loading />;
  return <Posts posts={data} isRefreshing={isFetching} />;
}
```

1. The cached value is shown, also after a reload.
2. The server is asked whether it has changed, with the ETag of the cached value.
3. A 304 keeps the value on screen. A 200 replaces it, on screen and in the cache.

If the request fails, the cached value stays on screen and `error` is set.

The server is asked whenever a component with this query appears, when the user comes back to the tab and
when the connection returns. Components that need the same value at the same time share one request.

`queryFn` can be any function that loads the value. With `etagFetch` the server doesn't have to send
the same value twice; for other clients see "Your own fetcher" in
[`@devi-cache/core`](https://github.com/jonaswahringer/devi/tree/main/packages/core#readme).

## The schema

Stored values outlive the code that wrote them. Without a check, an app update that expects another
shape would show the old value first, and could crash on it before it asks the server for a new one.
So `schema` is required: a stored value that does not fit is ignored and loaded again.

- Any library that follows [Standard Schema](https://standardschema.dev) works, such as Zod, Valibot
  or ArkType, but without asynchronous checks. Values from the server are not checked.
- Describe the value as it is after JSON. A `Date`, for example, is text there. If the schema converts
  a stored value or fills in defaults, your app gets the result. During development,
  a warning says so if a value does not fit its schema any more once it is stored.
- A missing or outdated schema is a type error. Vite does not check types, so run `tsc` in your build.
- `schema: "unchecked"` turns the check off. Then raise the `version` in `createDevi` when the shape
  changes. Do so too if only the meaning changes, for example euros to cents: no schema can see that.

## Options

`LocalFirstQueryOptions` are the options of `useQuery`, with these differences:

| Option | Default | |
|--------|---------|---|
| `schema` | required | What the value looks like, or `"unchecked"` |
| `ttl` | that of the devi instance | How long devi returns the saved value, in milliseconds. A value that is already on screen stays there |
| `enabled` | `true` | `false` stops automatic requests, but not `refetch()`. A cached value is shown anyway |

- `staleTime` and `refetchOnMount` are not available, because the server is asked every time. That also
  holds if your `QueryClient` has other defaults.
- `initialData` and `persister` are not available, because the cache takes their place.
- In devi, the key of the entry is the hash of the `queryKey`. To reach it outside of React, use
  `devi.get(hashKey(["feed"]))` with `hashKey` from `@tanstack/react-query`.

## Sign out

Put the user's id into every `queryKey` with private data, such as `["feed", userId]`. Then a user never
gets the values of another one, even if removing them failed.

On sign out, first stop showing the components of the user, because they would load their data again.
Then clear devi before TanStack Query, so that no stored value gets back into the query cache:

```ts
async function signOut() {
  await queryClient.cancelQueries();
  try {
    await devi.clear();
  } finally {
    queryClient.clear();
  }
}
```

If `signOut` fails, the data of this user may still be on the device. Say that you could not confirm that
it was removed, and offer a button that calls `signOut` again, which is safe. It depends on the `code` of
the error whether that helps:

- `timeout`: trying again helps, and the data may also be removed a little later without it.
- `unavailable`: the browser gives devi no storage, so trying again does not help until the app starts
  anew. Let the user go on. Data from before can still be there once the browser allows storage again.

Once `clear()` worked, devi does not store an answer to a request from before it.
