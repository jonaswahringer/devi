/** Uses every web package, and checks that the types say what they should. */
import { type DeviEntry, etagFetch, refresh } from "@devi/core";
import { DeviProvider, useDevi } from "@devi/react";
import { useLocalFirstQuery } from "@devi/react-query";
import { createDevi } from "@devi/web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

interface Item {
  title: string;
}

const devi = createDevi();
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
    select: (item) => item.title,
  });
  const title: string | undefined = data;
  return <p id="title">{title}</p>;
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
