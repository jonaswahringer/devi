/** Page under test. The address decides the options, the text shows the query result. */
import { etagFetch } from "@devi/core";
import { DeviProvider } from "@devi/react";
import { useLocalFirstQuery } from "@devi/react-query";
import { createDevi } from "@devi/web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";

declare global {
  var showId: (id: string) => void;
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

function Result() {
  const [id, setId] = useState(params.get("id") ?? "a");
  globalThis.showId = setId;
  const { status, fetchStatus, data } = useLocalFirstQuery({
    queryKey: ["item", id],
    queryFn: etagFetch<string>("/api"),
    schema: z.string(),
    staleTime: Number(params.get("staleTime") ?? 0),
    enabled: params.get("enabled") !== "false",
  });
  return `${status} ${fetchStatus} ${data ?? "-"}`;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <DeviProvider devi={devi}>
        {params.get("app") === "new" ? <NewResult /> : <Result />}
      </DeviProvider>
    </QueryClientProvider>
  </StrictMode>,
);
