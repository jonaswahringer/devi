# @devi/react

Hands a [devi](https://github.com/jonaswahringer/devi) instance to your React components.
Works with React 18 and later, on the web and in Expo apps.

```bash
npm install @devi/core @devi/web @devi/react     # browsers
npm install @devi/core @devi/mobile @devi/react  # Expo apps
```

```tsx
import { DeviProvider, useDevi } from "@devi/react";
import { createDevi } from "@devi/web"; // in Expo apps: "@devi/mobile"

const devi = createDevi(); // once, outside of any component

export function App() {
  return (
    <DeviProvider devi={devi}>
      <SignOut />
    </DeviProvider>
  );
}

function SignOut() {
  const devi = useDevi();
  return <button onClick={() => devi.clear()}>Sign out</button>;
}
```

- `DeviProvider` takes `DeviProviderProps`: `devi` and `children`.
- `useDevi` returns the instance and throws outside of a provider.

To show data from the cache, use
[`@devi/react-query`](https://github.com/jonaswahringer/devi/tree/main/packages/react-query#readme).
