/** Page under test. The address decides the options, the text shows the query result. */
import { etagFetch } from "@devi-cache/core";
import { DeviProvider } from "@devi-cache/react";
import { useLocalFirstQuery } from "@devi-cache/react-query";
import { createDevi } from "@devi-cache/web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";

declare global {
  var showId: (id: string) => void;
  var finishRead: () => void;
  var signOut: () => Promise<void>;
  var queryClient: QueryClient;
}

const params = new URLSearchParams(location.search);
const devi = createDevi();
/** With `?defaults=<JSON>`, the app has these defaults for all of its queries. */
const defaults = JSON.parse(params.get("defaults") ?? "{}");
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, ...defaults } } });

/** The first version of the app stores the text itself, the second one an object around it. */
const NewItem = z.object({ text: z.string() });

function NewResult() {
  const { status, fetchStatus, data } = useLocalFirstQuery({
    queryKey: ["item", "a"],
    queryFn: etagFetch<z.infer<typeof NewItem>>("/api", {
      parse: async (response) => ({ text: await response.json() }),
    }),
    schema: NewItem,
  });
  return `${status} ${fetchStatus} ${data ? data.text.toUpperCase() : "-"}`;
}

/** With `?read=held`, stored values arrive only once `finishRead` is called. */
if (params.get("read") === "held") {
  const { promise, resolve } = Promise.withResolvers<void>();
  globalThis.finishRead = resolve;
  const read = devi.get.bind(devi);
  devi.get = async <T,>(key: string) => {
    const entry = await read<T>(key);
    await promise;
    return entry;
  };
}

function Result() {
  const [id, setId] = useState(params.get("id") ?? "a");
  globalThis.showId = setId;
  const { status, fetchStatus, data } = useLocalFirstQuery({
    queryKey: ["item", id],
    queryFn: etagFetch<string>("/api"),
    schema: z.string(),
    queryKeyHashFn: params.has("hash") ? (key) => `${params.get("hash")} ${key.join()}` : undefined,
    enabled: params.get("enabled") !== "false",
  });
  return `${status} ${fetchStatus} ${data ?? "-"}`;
}

const root = createRoot(document.getElementById("root")!);
globalThis.queryClient = queryClient;
globalThis.signOut = async () => {
  root.unmount();
  await queryClient.cancelQueries();
  await devi.clear();
  queryClient.clear();
};

root.render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <DeviProvider devi={devi}>
        {params.get("app") === "new" ? <NewResult /> : <Result />}
      </DeviProvider>
    </QueryClientProvider>
  </StrictMode>,
);
