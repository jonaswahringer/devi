# @devi/mobile

[devi](https://github.com/jonaswahringer/devi) for Expo apps, stored in SQLite.
It contains no web code.

```bash
npm install @devi/core @devi/mobile
npx expo install expo-sqlite
```

`expo install` picks the `expo-sqlite` version that fits your Expo SDK (51 or later).

```ts
import { createDevi } from "@devi/mobile";

export const devi = createDevi();
```

`createDevi` takes `MobileDeviOptions`: the options described in
[`@devi/core`](https://github.com/jonaswahringer/devi/tree/main/packages/core#readme), plus

| Option | Default | |
|--------|---------|---|
| `directory` | the `expo-sqlite` default | Folder of the database file `devi-<name>.db` |

The default folder is part of device backups. Pass the app's cache folder to keep the cache out of them;
the system may then delete it when space runs low.

## One codebase for web and mobile

Give each platform its own file, and Metro picks the right one:

```ts
// devi.native.ts
import { createDevi } from "@devi/mobile";
export const devi = createDevi();

// devi.web.ts
import { createDevi } from "@devi/web";
export const devi = createDevi();
```

## Tested so far

The storage is tested against real SQLite and compiled against the types of `expo-sqlite`.
It has not run on a device or simulator yet.
