/** Installs the Next.js example with the packages of this checkout and starts it. */
import path from "node:path";
import { build } from "./build.ts";
import { createConsumer } from "./consumer.ts";
import { repoRoot } from "./packages.ts";

console.log("Installing the example, this takes a moment…");
await build();
const example = await createConsumer(path.join(repoRoot, "examples/nextjs"));
await example.run("next", "build");
const server = await example.serve("next", "start", "--hostname", "127.0.0.1");
console.log(`Example → ${server.url} (stop with Ctrl+C)`);

process.on("SIGINT", async () => {
  await server.stop();
  await example.remove();
  process.exit();
});
