"use client";

import { DeviProvider } from "@devi-cache/react";
import { createDevi } from "@devi-cache/web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";

// Also runs on the server, where it does nothing: devi opens its database on first use.
const devi = createDevi({ name: "nextjs-example" });

export function Providers({ children }: { children: ReactNode }) {
  // Not at module level: on the server, that would share one client between all visitors.
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <DeviProvider devi={devi}>{children}</DeviProvider>
    </QueryClientProvider>
  );
}
