import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(root, "..");

const pages = ["vanilla", "standalone", "react", "react-query"];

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
  plugins: [react(), trailingSlash()],
  server: {
    port: 8080,
    fs: { allow: [repoRoot] },
  },
  optimizeDeps: {
    exclude: ["@devi-cache/core", "@devi-cache/web", "@devi-cache/react", "@devi-cache/react-query"],
  },
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(root, "index.html"),
        vanilla: path.resolve(root, "vanilla/index.html"),
        standalone: path.resolve(root, "standalone/index.html"),
        react: path.resolve(root, "react/index.html"),
        reactQuery: path.resolve(root, "react-query/index.html"),
      },
    },
  },
});
