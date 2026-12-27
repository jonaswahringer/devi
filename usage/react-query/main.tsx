/** With TanStack Query: the cached post is there after a reload while the current one loads. */
import { etagFetch } from "@devi/core";
import { DeviProvider } from "@devi/react";
import { useLocalFirstQuery } from "@devi/react-query";
import { createDevi } from "@devi/web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";

type Post = { id: number; title: string; body: string };

const devi = createDevi({ name: "usage" });
const queryClient = new QueryClient();

function PostDetails({ id }: { id: number }) {
  const { data, isFetching, error } = useLocalFirstQuery({
    queryKey: ["post", id],
    queryFn: etagFetch<Post>(`https://jsonplaceholder.typicode.com/posts/${id}`),
  });

  if (!data) return <p>{error ? error.message : "Loading…"}</p>;
  return (
    <article>
      <h2>{data.title}</h2>
      <p>{data.body}</p>
      <small>{isFetching ? "Refreshing…" : "Up to date"}</small>
    </article>
  );
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <DeviProvider devi={devi}>
      <main style={{ fontFamily: "system-ui", padding: "1.5rem" }}>
        <p><a href="/">← all examples</a></p>
        <h1>@devi/react-query</h1>
        <PostDetails id={1} />
      </main>
    </DeviProvider>
  </QueryClientProvider>,
);
