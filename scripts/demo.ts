/** Installs the Next.js example with the packages of this checkout and starts it. */
import path from "node:path";
import { build } from "./build.ts";
import { createConsumer, type Server } from "./consumer.ts";
import { repoRoot } from "./packages.ts";

console.log("Installing the example, this takes a moment…");
await build();
const example = await createConsumer(path.join(repoRoot, "examples/nextjs"));
let server: Server | undefined;

async function exit(code: number): Promise<never> {
  await server?.stop();
  await example.remove();
  process.exit(code);
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => void exit(0));

try {
  await example.run("next", "build");
  server = await example.serve("next", "start", "--hostname", "127.0.0.1");
  console.log(`Example → ${server.url} (stop with Ctrl+C)`);
} catch (error) {
  console.error(error);
  await exit(1);
}
