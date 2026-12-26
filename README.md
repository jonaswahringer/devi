# devi

**On-device cache for local-first TypeScript apps.** devi persists data where your app runs — IndexedDB in the browser, SQLite in Expo apps — so the UI can paint from disk before the network answers.

---

```tsx
const { data, isFetching } = useLocalFirstQuery({
  queryKey: ["feed"],
  queryFn: etagFetch<Post[]>("/api/feed"),
  schema: z.array(Post),
});
```

On a reload, `data` is there before the request is answered. If nothing changed, the server only says `304`. If an app update expects another shape than the stored one, the `schema` notices and the value is loaded again.

> **Status:** 0.1.0, not published yet. What is still open: [RELEASE.md](./RELEASE.md).

---

## Packages

| Package | Install when |
|---------|----------------|
| [`@devi/core`](./packages/core) | Always. Cache interface, lifetimes, ETag refresh. No dependencies |
| [`@devi/web`](./packages/web) | Your app runs in a browser |
| [`@devi/mobile`](./packages/mobile) | Your app is an Expo app. Contains no web code |
| [`@devi/react`](./packages/react) | You use React (`react >=18`) |
| [`@devi/react-query`](./packages/react-query) | You use TanStack Query |

Each README has the setup and the complete API of its package.

---

## What is this library?

devi is a **T0 storage layer**: durable read/write for entities you want available offline or on repeat visits. It hides platform details behind one `Devi` interface with TTL, retention, a size limit and ETags.

It is **not** a data-fetching framework. It does not replace HTTP clients, GraphQL, or tRPC. It holds bytes on device; something else decides when to fetch and how to show loading state.

---

## Who is this for?

Teams building **React / React Native / full-stack TypeScript** apps that already use (or plan to use) **[TanStack Query](https://tanstack.com/query)** for server state and want:

- Instant first paint from last session’s data
- Write-through persistence after successful API responses
- One cache API across web and mobile

If you only need in-memory request deduplication, Query alone is enough. devi matters when **reload survival** and **platform-specific storage** are requirements.

---

## Which apps benefit?

| App type | Why devi helps |
|----------|----------------|
| **Dashboards & feeds** | Lists and detail views feel loaded immediately; background refresh updates in place |
| **SaaS with heavy rereads** | Settings, projects, docs — same data across sessions without cold starts |
| **Mobile / flaky networks** | SQLite- or IndexedDB-backed cache when connectivity is intermittent |
| **T3 / Next.js / Expo monorepos** | Shared persistence story beside tRPC + Query |
| **Offline-capable tools** | Reference data stays readable on device |

Less relevant for purely static sites, one-shot forms, or apps where every screen must always show live server data with no stale tolerance.

---

## TanStack Query integration

Recommended split:

| Layer | Tool | Role |
|-------|------|------|
| Orchestration | `@tanstack/react-query` | Fetch, dedup, `staleTime`, mutations, hydration |
| T0 storage | **devi** | Durable local copy; seeds the query, writes through on success |

**Without TanStack Query**, devi works too. Then your app decides when to load and try again: see [Without a query library](./packages/core/README.md#without-a-query-library).

Query owns the request lifecycle. devi owns what survives a tab close or app restart. `useLocalFirstQuery` connects the two: the cached value enters the query as real data with its true age, so `staleTime` also holds after a reload and a failed request leaves the value on screen.

---

## How devi differs from TanStack DB and other options

| Approach | What it optimizes | vs devi |
|----------|-------------------|---------|
| **[TanStack Query](https://tanstack.com/query)** alone | In-memory server-state, refetch rules | Complements devi — use both; optional `persistQueryClient` is a separate, Query-shaped persistence path |
| **[TanStack DB](https://tanstack.com/db)** | Normalized collections, live queries, sync engines, client SQL | Broader local-first **database + sync** stack; devi is a thinner **cache adapter** under Query, not a replacement for Electric/PGlite-style sync |
| **SWR + custom `provider`** | Stale-while-revalidate with a persisted `Map` | Same UX idea; devi adds storage for web and Expo, TTL and ETags |
| **`persistQueryClient`** | Dehydrate entire Query cache to localStorage | Good for session restore; devi gives **per-key** control, TTL, LRU, and binary values |
| **Raw `localStorage` / IndexedDB** | DIY persistence | devi handles schema, transactions, workers and tabs |

**Rule of thumb:** choose **TanStack DB** when you need client-side SQL, live relational queries, or a sync engine as the product core. Choose **devi + Query** when you have a normal REST/tRPC API and want **fast cached reads** with minimal new concepts.

---

## Working on devi

You need [Bun](https://bun.sh).

```bash
bun install
bunx playwright-core install chromium-headless-shell  # once, for the browser tests
bun test                                              # builds the packages first
bun run usage                                         # small examples on http://localhost:8080
bun run demo                                          # the Next.js example
```

| Command | What it does |
|---------|--------------|
| `bun run test:unit`, `bun run test:browser` | One part of the tests |
| `bun run test:consumers` | Installs the packed packages in a Vite, a Next.js and a mobile project |
| `bun run typecheck` | Checks the types of everything, tests included |
| `bun run api:update` | Records a change of the public API in `api/` |

### How it fits together

```
useLocalFirstQuery ── refresh ── Devi ── Store
  react-query          core      core    │
                                         ├─ web:    worker ── IndexedDB
                                         ├─ mobile: SQLite
                                         └─ core:   memory (session entries)
```

Policy (lifetimes, retention, limits, ETags) lives in core, once. A platform only implements the small `Store` interface, and `tests/support/storeContract.ts` says what each one has to do.

---

wahringer – oss
