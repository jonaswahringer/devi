/** Page under test. The address decides the options, the text shows the query result. */
import { etagFetch } from "@devi/core";
import { DeviProvider } from "@devi/react";
import { useLocalFirstQuery } from "@devi/react-query";
import { createDevi } from "@devi/web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";

declare global {
  var showId: (id: string) => void;
}

const params = new URLSearchParams(location.search);
const devi = createDevi();
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function Result() {
  const [id, setId] = useState(params.get("id") ?? "a");
  globalThis.showId = setId;
  const { status, fetchStatus, data } = useLocalFirstQuery({
    queryKey: ["item", id],
    queryFn: etagFetch<string>("/api"),
    staleTime: Number(params.get("staleTime") ?? 0),
    enabled: params.get("enabled") !== "false",
  });
  return `${status} ${fetchStatus} ${data ?? "-"}`;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <DeviProvider devi={devi}>
        <Result />
      </DeviProvider>
    </QueryClientProvider>
  </StrictMode>,
);
