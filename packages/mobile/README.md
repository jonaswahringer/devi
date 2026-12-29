# @devi-cache/mobile

[devi](https://github.com/jonaswahringer/devi) for Expo apps, stored in SQLite.
It contains no web code.

```bash
npm install @devi-cache/core @devi-cache/mobile
npx expo install expo-sqlite
```

`expo install` picks the `expo-sqlite` version that fits your Expo SDK (52 or later).

```ts
import { createDevi } from "@devi-cache/mobile";

export const devi = createDevi();
```

`createDevi` takes `MobileDeviOptions`: the options described in
[`@devi-cache/core`](https://github.com/jonaswahringer/devi/tree/main/packages/core#readme), plus

| Option | Default | |
|--------|---------|---|
| `directory` | the `expo-sqlite` default | Folder of the database file `devi-<name>.db` |

The default folder is part of device backups. Pass the app's cache folder to keep the cache out of them;
the system may then delete it when space runs low.

A custom `serializer` must not return text with a NUL character (`\0`): older versions of `expo-sqlite`
cut the text off there on iOS. JSON never contains one.

## With React Query

[`@devi-cache/react-query`](https://github.com/jonaswahringer/devi/tree/main/packages/react-query#readme)
works the same as on the web, with one exception: outside a browser, TanStack Query does not notice on
its own when the connection returns or when the user comes back to the app. Connect both once, as its
[React Native guide](https://tanstack.com/query/latest/docs/framework/react/react-native#online-status-management)
shows. Until then, the server is only asked when a component appears.

## One codebase for web and mobile

Give each platform its own file, and Metro picks the right one:

```ts
// devi.native.ts
import { createDevi } from "@devi-cache/mobile";
export const devi = createDevi();

// devi.web.ts
import { createDevi } from "@devi-cache/web";
export const devi = createDevi();
```

## Tested so far

The storage is tested against real SQLite and compiled against the types of `expo-sqlite`.
It has not run on a device or simulator yet.
