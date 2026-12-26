# devi with Next.js

A news page whose server is slow on purpose: it answers after 1.5 seconds. Reload the page, and the news is
there at once, from the cache. Then the server answers 304, or 200 if someone published a post.

The packages are not on npm yet, so start it from the root of this repository:

```bash
bun install
bun run demo
```

| File | What to look at |
|------|-----------------|
| `app/providers.tsx` | Creates the devi instance |
| `app/feed.tsx` | Shows the news with `useLocalFirstQuery` and `etagFetch` |
| `app/api/feed/route.ts` | Answers 304 if the ETag still matches |

`app/useLoadTimes.ts` only measures the times on the page. Your app doesn't need it.
