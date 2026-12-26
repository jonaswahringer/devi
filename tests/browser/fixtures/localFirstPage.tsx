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
  var finishCheck: () => void;
  var signOut: () => Promise<void>;
  var queryClient: QueryClient;
}

const params = new URLSearchParams(location.search);
const devi = createDevi();
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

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

/** With `?check=held`, stored values are checked only once `finishCheck` is called. */
const checked = new Promise<void>((resolve) => {
  globalThis.finishCheck = resolve;
  if (params.get("check") !== "held") resolve();
});
const Item = z.string().refine(() => checked.then(() => true));

function Result() {
  const [id, setId] = useState(params.get("id") ?? "a");
  globalThis.showId = setId;
  const { status, fetchStatus, data } = useLocalFirstQuery({
    queryKey: ["item", id],
    queryFn: etagFetch<string>("/api"),
    schema: Item,
    staleTime: Number(params.get("staleTime") ?? 0),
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
