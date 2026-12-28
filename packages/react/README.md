# @devi-cache/react

Hands a [devi](https://github.com/jonaswahringer/devi) instance to your React components.
Works with React 18 and later, on the web and in Expo apps.

```bash
npm install @devi-cache/core @devi-cache/web @devi-cache/react     # browsers
npm install @devi-cache/core @devi-cache/mobile @devi-cache/react  # Expo apps
```

```tsx
import { DeviProvider, useDevi } from "@devi-cache/react";
import { createDevi } from "@devi-cache/web"; // in Expo apps: "@devi-cache/mobile"

const devi = createDevi(); // once, outside of any component

export function App() {
  return (
    <DeviProvider devi={devi}>
      <RemoveSavedData />
    </DeviProvider>
  );
}

function RemoveSavedData() {
  const devi = useDevi();
  const remove = () => devi.clear().catch(() => alert("Could not confirm the removal. Please try again."));
  return <button onClick={remove}>Remove saved data</button>; // in Expo apps: <Button> from "react-native"
}
```

- `DeviProvider` takes `DeviProviderProps`: `devi` and `children`.
- `useDevi` returns the instance and throws outside of a provider.
- React Native's `Button` takes `title` and `onPress` instead of a text and `onClick`.

To show data from the cache, use
[`@devi-cache/react-query`](https://github.com/jonaswahringer/devi/tree/main/packages/react-query#readme).
