# @devi-cache/web

[devi](https://github.com/jonaswahringer/devi) for browsers, stored in IndexedDB.

```bash
npm install @devi-cache/core @devi-cache/web
```

```ts
import { createDevi } from "@devi-cache/web";

export const devi = createDevi({ name: "default", ttl: 7 * 24 * 60 * 60 * 1000 });
```

`createDevi` takes the options described in
[`@devi-cache/core`](https://github.com/jonaswahringer/devi/tree/main/packages/core#readme),
where you also find how to read, write and refresh.

## Content Security Policy

devi runs its storage in a Web Worker. The code of the worker is part of the package, and the page
starts it from a `blob:` address. So there is no extra file to serve, and it also works offline once
your app has loaded.

If your site sends a Content Security Policy, it has to allow such workers. Add `blob:` to the
`worker-src` of the policy you already have, for example:

```http
Content-Security-Policy: default-src 'self'; worker-src 'self' blob:
```

- Change the existing policy. A second header can only forbid more, not allow more.
- `unsafe-eval` and `unsafe-inline` are not needed.
- Without a policy, there is nothing to do.

If the policy forbids the worker, reads and writes fail with the code `unavailable` and a message that
leads here. `refresh` and `useLocalFirstQuery` go on with the network.

## Good to know

- **Server rendering:** calling `createDevi` on a server is safe, nothing is opened before the first
  read or write. Those fail there with the code `unavailable`.
- **One instance:** create devi once and share it. Every instance has its own worker, which takes about
  3 MB of memory in Chromium until you call `close()`.
- **Long sessions:** if the browser drops the connection or ends the worker, for example in the
  background, devi opens a new one. A call that the browser interrupts midway may fail with the code
  `storage`; the next one works. If the storage does not answer, calls fail with the code `timeout`
  instead of waiting, and `refresh` and `useLocalFirstQuery` go on with the network.
- **Tabs:** all tabs of an origin share the entries.
- **Blocked storage:** if the user blocks site data, or the page runs in a sandboxed frame, calls fail
  with the code `unavailable`, and `refresh` and `useLocalFirstQuery` go on with the network.
- **Lifetime of the data:** browsers may delete it when space runs low. Safari also deletes it after seven
  days of using Safari without a click or tap on your site; apps on the Home Screen are exempt. Treat
  every entry as something you can load again.
- **Bundlers:** tested with Vite and Next.js (Turbopack), without extra configuration.
- **Browsers:** tested in Chromium. Firefox and Safari have everything it needs, but are not tested yet.
