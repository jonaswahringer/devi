"use client";

import { etagFetch } from "@devi-cache/core";
import { useLocalFirstQuery } from "@devi-cache/react-query";
import { Posts } from "../lib/feed";
import { useLoadTimes } from "./useLoadTimes";

const FEED_URL = "/api/feed";

export function Feed() {
  const { data: posts, isFetching, dataUpdatedAt } = useLocalFirstQuery({
    queryKey: ["feed"],
    queryFn: etagFetch<Posts>(FEED_URL),
    schema: Posts,
  });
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
          <p className="empty">Loading, nothing cached yet…</p>
        )}
      </section>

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
        <button onClick={() => void fetch(FEED_URL, { method: "POST" }).then(() => location.reload())}>
          Publish a post, then reload
        </button>
      </div>
    </>
  );
}
