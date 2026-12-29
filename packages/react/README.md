# @devi-cache/react

Hands a [devi](https://github.com/jonaswahringer/devi) instance to your React components.
Works with React 18 and later.

```bash
npm install @devi-cache/core @devi-cache/web @devi-cache/react     # browsers
```

```tsx
import { DeviProvider, useDevi } from "@devi-cache/react";
import { createDevi } from "@devi-cache/web";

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
  return <button onClick={remove}>Remove saved data</button>;
}
```

- `DeviProvider` takes `DeviProviderProps`: `devi` and `children`.
- `useDevi` returns the instance and throws outside of a provider.

To show data from the cache, use
[`@devi-cache/react-query`](https://github.com/jonaswahringer/devi/tree/main/packages/react-query#readme).
