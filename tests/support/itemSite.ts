import path from "node:path";

/** The API behind the page. Tests change it and decide when it answers. */
export interface ItemApi {
  body: string;
  etag: string;
  status: number;
  gate: Promise<void>;
  answers: number[];
}

/** Serves a page from `tests/browser/fixtures` together with an API it can load an item from. */
export async function serveItemSite(fixture: string) {
  const bundle = await Bun.build({
    entrypoints: [path.join(import.meta.dirname, "../browser/fixtures", fixture)],
    target: "browser",
    define: { "process.env.NODE_ENV": '"development"' },
  });
  const script = await bundle.outputs[0]!.text();
  const api = {} as ItemApi;
  reset();

  function reset(): void {
    Object.assign(api, { body: "one", etag: '"1"', status: 200, gate: Promise.resolve(), answers: [] });
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/": () =>
        new Response('<!doctype html><div id="root"></div><script type="module" src="/page.js"></script>', {
          headers: { "Content-Type": "text/html" },
        }),
      "/page.js": () => new Response(script, { headers: { "Content-Type": "text/javascript" } }),
      "/api": async (request) => {
        await api.gate;
        const isCurrent = request.headers.get("If-None-Match") === api.etag;
        const status = api.status !== 200 ? api.status : isCurrent ? 304 : 200;
        api.answers.push(status);
        const headers = { ETag: api.etag, "Cache-Control": "no-store" };
        return new Response(status === 200 ? JSON.stringify(api.body) : null, { status, headers });
      },
    },
  });

  return {
    url: server.url.href,
    api,
    reset,
    /** Hold back all answers until the returned function is called. */
    holdAnswers(): () => void {
      const { promise, resolve } = Promise.withResolvers<void>();
      api.gate = promise;
      return resolve;
    },
    stop: () => server.stop(true),
  };
}
