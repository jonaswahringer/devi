# @devi/web

[devi](https://github.com/jonaswahringer/devi) for browsers, stored in IndexedDB.

```bash
npm install @devi/core @devi/web
```

```ts
import { createDevi } from "@devi/web";

export const devi = createDevi({ name: "default", ttl: 7 * 24 * 60 * 60 * 1000 });
```

`createDevi` takes the options described in
[`@devi/core`](https://github.com/jonaswahringer/devi/tree/main/packages/core#readme),
where you also find how to read, write and refresh.

## Good to know

- **Server rendering:** calling `createDevi` on a server is safe, nothing is opened before the first
  read or write. Those fail there with the code `unavailable`.
- **Worker:** the database runs in a Web Worker. If a worker can't start, because of a bundler, a
  content security policy or an embedded browser, the page uses the same database directly.
- **Long sessions:** if the browser drops the connection or ends the worker, for example in the
  background, devi opens a new one. If the storage does not answer, calls fail with the code `timeout`
  instead of waiting, and `refresh` and `useLocalFirstQuery` go on with the network.
- **Tabs:** all tabs of an origin share the entries. `session` entries belong to one tab.
- **Lifetime of the data:** browsers may delete it when space runs low, and Safari does so after seven
  days without a visit. Treat every entry as something you can load again.
- **Bundlers:** tested with Vite and Next.js (Turbopack), without extra configuration.
- **Browsers:** tested in Chromium. Firefox and Safari have everything it needs, but are not tested yet.
