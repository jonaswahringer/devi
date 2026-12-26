import { z } from "zod";

export const Post = z.object({ id: z.number(), title: z.string(), author: z.string() });
export type Post = z.infer<typeof Post>;

/** Lets devi notice when the stored news no longer have the shape the app expects. */
export const Posts = z.array(Post);
export type Posts = z.infer<typeof Posts>;
