import path from "node:path";
import { repoRoot } from "../../scripts/packages.ts";

const importMap = {
  imports: {
    "@devi-cache/core": "/packages/core/dist/index.js",
    "@devi-cache/core/internal": "/packages/core/dist/internal.js",
    "@devi-cache/web": "/packages/web/dist/index.js",
  },
};

const blankPage = `<!doctype html><title>devi test</title>
<script type="importmap">${JSON.stringify(importMap)}</script>`;

const transpiler = new Bun.Transpiler({ loader: "ts" });

export interface TestSiteOptions {
  contentSecurityPolicy?: string;
}

/** Serves the built packages without a bundler, on an empty page with an import map. */
export function serveTestSite({ contentSecurityPolicy }: TestSiteOptions = {}) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/") {
        const headers: Record<string, string> = { "Content-Type": "text/html" };
        if (contentSecurityPolicy) headers["Content-Security-Policy"] = contentSecurityPolicy;
        return new Response(blankPage, { headers });
      }
      const file = Bun.file(path.join(repoRoot, pathname));
      if (!(await file.exists())) return new Response("Not found", { status: 404 });
      if (!pathname.endsWith(".ts")) return new Response(file);
      return new Response(transpiler.transformSync(await file.text()), {
        headers: { "Content-Type": "text/javascript" },
      });
    },
  });
}
