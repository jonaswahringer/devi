"use client";

import { DeviHttpError, etagFetch } from "@devi-cache/core";
import { useLocalFirstQuery } from "@devi-cache/react-query";
import { useMutation } from "@tanstack/react-query";
import { Posts } from "../lib/feed";
import { useLoadTimes } from "./useLoadTimes";

const FEED_URL = "/api/feed";

async function publishPost(): Promise<void> {
  const response = await fetch(FEED_URL, { method: "POST" });
  if (!response.ok) throw new DeviHttpError(response);
}

export function Feed() {
  const { data: posts, error, isFetching, dataUpdatedAt } = useLocalFirstQuery({
    queryKey: ["feed"],
    queryFn: etagFetch<Posts>(FEED_URL),
    schema: Posts,
  });
  const publish = useMutation({ mutationFn: publishPost, onSuccess: () => location.reload() });
  const { visibleAfter, answer } = useLoadTimes(FEED_URL, posts !== undefined, dataUpdatedAt);

  return (
    <>
      <section className="posts" aria-busy={isFetching}>
        {posts ? (
          <ul>
            {posts.map((post) => (
              <li key={post.id}>
                <strong>{post.title}</strong>
                <span>{post.author}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">{error ? "Nothing to show." : "Loading, nothing cached yet…"}</p>
        )}
      </section>
      {error && <p role="alert">Could not load the current news: {error.message}</p>}
      {publish.error && <p role="alert">Could not publish: {publish.error.message}</p>}

      <dl className="times">
        <dt>News on screen after</dt>
        <dd data-testid="visible">{visibleAfter === undefined ? "…" : `${visibleAfter} ms`}</dd>
        <dt>Server answered</dt>
        <dd data-testid="answer">
          {answer ? `${answer.status} after ${answer.after} ms` : "waiting…"}
        </dd>
      </dl>

      <div className="actions">
        <button onClick={() => location.reload()}>Reload the page</button>
        <button onClick={() => publish.mutate()} disabled={publish.isPending}>
          Publish a post, then reload
        </button>
      </div>
    </>
  );
}
