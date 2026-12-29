/** Stands in for a database. Lives as long as the server runs. */
import type { Post } from "./feed";

const upcoming = ["Trains run every ten minutes", "The library opens on Sundays", "New bridge is open"];

interface FeedState {
  version: number;
  posts: Post[];
}

// Next.js may load this module once per route, so the state can't live in the module.
const holder = globalThis as typeof globalThis & { feedState?: FeedState };

function state(): FeedState {
  holder.feedState ??= {
    version: 1,
    posts: [
      { id: 2, title: "Market moves to the main square", author: "Mira" },
      { id: 1, title: "Swimming pool closes for repairs", author: "Tom" },
    ],
  };
  return holder.feedState;
}

export function readFeed(): { posts: Post[]; etag: string } {
  const { posts, version } = state();
  return { posts, etag: `"feed-${version}"` };
}

export function publishPost(): void {
  const feed = state();
  const title = upcoming[(feed.version - 1) % upcoming.length]!;
  feed.posts = [{ id: feed.posts.length + 1, title, author: "Ada" }, ...feed.posts];
  feed.version += 1;
}
