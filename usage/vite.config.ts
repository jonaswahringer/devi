import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(root, "..");

const pages = ["vanilla"];

/** Redirect /vanilla to /vanilla/, where the relative script paths of the page work. */
function trailingSlash(): Plugin {
  return {
    name: "trailing-slash",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (!pages.includes(url.pathname.slice(1))) return next();
        res.writeHead(302, { Location: `${url.pathname}/${url.search}` }).end();
      });
    },
  };
}

export default defineConfig({
  root,
  appType: "mpa",
  plugins: [trailingSlash()],
  server: {
    port: 8080,
    fs: { allow: [repoRoot] },
  },
  optimizeDeps: {
    exclude: ["@devi-cache/core", "@devi-cache/web"],
  },
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(root, "index.html"),
        vanilla: path.resolve(root, "vanilla/index.html"),
      },
    },
  },
});
