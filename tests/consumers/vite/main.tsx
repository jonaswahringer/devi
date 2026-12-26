/** Uses every web package, and checks that the types say what they should. */
import { type DeviEntry, etagFetch, refresh } from "@devi-cache/core";
import { DeviProvider, useDevi } from "@devi-cache/react";
import { useLocalFirstQuery } from "@devi-cache/react-query";
import { createDevi } from "@devi-cache/web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import * as v from "valibot";
import { z } from "zod";

const Item = z.object({ title: z.string() });
type Item = z.infer<typeof Item>;

const devi = createDevi();
// For the test that looks for advice in the console.
Object.assign(globalThis, { storeLargeValue: () => devi.set("large", "x".repeat(1_100_000)) });
const queryClient = new QueryClient();

function Visits() {
  const devi = useDevi();
  const [visits, setVisits] = useState<number>();

  useEffect(() => {
    void (async () => {
      const entry: DeviEntry<number> | undefined = await devi.get<number>("visits");
      const next = (entry?.value ?? 0) + 1;
      await devi.set("visits", next);
      setVisits(next);
    })();
  }, [devi]);

  return <p id="visits">{visits}</p>;
}

function ItemTitle() {
  const { data } = useLocalFirstQuery({
    queryKey: ["item"],
    queryFn: async (): Promise<Item> => ({ title: "loaded" }),
    schema: Item,
    select: (item) => item.title,
  });
  const title: string | undefined = data;
  return <p id="title">{title}</p>;
}

export function useTypesOnly(): void {
  const query = { queryKey: ["item"], queryFn: async (): Promise<Item> => ({ title: "" }) };
  useLocalFirstQuery({ ...query, schema: v.object({ title: v.string() }) });
  useLocalFirstQuery({ ...query, schema: "unchecked" });
  // @ts-expect-error The schema is required.
  useLocalFirstQuery(query);
  // @ts-expect-error The schema describes something else.
  useLocalFirstQuery({ ...query, schema: z.object({ name: z.string() }) });
}

export async function typesOnly(): Promise<void> {
  const item: Item = await refresh(devi, "item", etagFetch<Item>("/item"));
  // @ts-expect-error The value is an Item, not a number.
  const wrong: number = await refresh(devi, "item", etagFetch<Item>("/item"));
  // @ts-expect-error There are only two kinds of retention.
  await devi.set("item", item, { retention: "forever", ttl: wrong });
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <DeviProvider devi={devi}>
      <Visits />
      <ItemTitle />
    </DeviProvider>
  </QueryClientProvider>,
);
