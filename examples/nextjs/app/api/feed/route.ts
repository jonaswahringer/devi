import { publishPost, readFeed } from "../../../lib/feedServer";

/** Slow on purpose, so you can see what is on screen before the answer. */
const DELAY_MS = 1500;

export async function GET(request: Request): Promise<Response> {
  await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
  const { posts, etag } = readFeed();
  const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
  if (request.headers.get("If-None-Match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return Response.json(posts, { headers });
}

export async function POST(): Promise<Response> {
  publishPost();
  return new Response(null, { status: 204 });
}
