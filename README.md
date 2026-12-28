# devi

**On-device cache for local-first TypeScript apps.** devi persists data where your app runs — IndexedDB in the browser, SQLite in Expo apps — so the UI can paint from disk before the network answers.

---

> **Status:** in development, not published yet.

---

## Packages

| Package | Install when |
|---------|----------------|
| [`@devi-cache/core`](./packages/core) | Always. Cache interface, lifetimes, ETag refresh. No dependencies |
| [`@devi-cache/web`](./packages/web) | Your app runs in a browser |

Each README has the setup and the complete API of its package.

---

## What is this library?

devi is a **T0 storage layer**: durable read/write for entities you want available offline or on repeat visits. It hides platform details behind one `Devi` interface with TTL, a size limit and ETags.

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
```

| Command | What it does |
|---------|--------------|
| `bun run test:unit`, `bun run test:browser` | One part of the tests |
| `bun run typecheck` | Checks the types of everything, tests included |

### How it fits together

Policy (lifetimes, limits, ETags) lives in core, once. A platform only implements the small `Store` interface, and `tests/support/storeContract.ts` says what each one has to do.

---

[MIT](./LICENSE) · wahringer – oss
