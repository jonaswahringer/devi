import index from "./index.html";
import vanilla from "./vanilla/index.html";

const server = Bun.serve({
  development: true,
  port: 8080,
  routes: {
    "/": index,
    "/vanilla/": vanilla,
  },
});

console.log(`Usage examples → http://localhost:${server.port}`);
