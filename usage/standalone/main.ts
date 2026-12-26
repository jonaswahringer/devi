/** Without a query library: the stored post first, then the current one, also after an outage. */
import { etagFetch } from "@devi/core";
import { createDevi } from "@devi/web";
import { z } from "zod";
import { localFirst } from "./localFirst.ts";

const Post = z.object({ id: z.number(), title: z.string(), body: z.string() });
type Post = z.infer<typeof Post>;

const devi = createDevi({ name: "usage" });
const title = document.getElementById("title")!;
const status = document.getElementById("status")!;

const post = localFirst(
  devi,
  "standalone-post",
  etagFetch<Post>("https://jsonplaceholder.typicode.com/posts/1"),
  {
    schema: Post,
    onChange({ value, error, isLoading }) {
      title.textContent = value?.title ?? "Nothing stored yet";
      if (isLoading) status.textContent = "Loading…";
      else status.textContent = error ? "Could not load the current post, trying again" : "Up to date";
    },
  },
);

document.getElementById("reload")!.addEventListener("click", () => void post.reload());
