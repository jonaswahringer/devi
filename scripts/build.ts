/** Builds every package into its `dist` folder: one JavaScript and one type file per source file. */
import { rm } from "node:fs/promises";
import { $ } from "bun";
import { buildOrder, type PackageFolder, packagePath } from "./packages.ts";

export async function build(): Promise<void> {
  for (const group of buildOrder) await Promise.all(group.map(buildPackage));
}

async function buildPackage(folder: PackageFolder): Promise<void> {
  await rm(packagePath(folder, "dist"), { recursive: true, force: true });
  await $`bunx tsc -p ${packagePath(folder)}`;
  if (folder === "web") await embedWorker();
}

/**
 * The worker is published as text inside the package and not as a file, see `openWebStore.ts`.
 * It is minified here, because the bundler of an app does not look inside a string.
 */
async function embedWorker(): Promise<void> {
  const { outputs } = await Bun.build({
    entrypoints: [packagePath("web", "src/worker.ts")],
    target: "browser",
    format: "esm",
    minify: true,
  });
  const code = JSON.stringify((await outputs[0]!.text()).trim());
  await Bun.write(packagePath("web", "dist/workerCode.js"), `export const workerCode = ${code};\n`);
  for (const file of ["worker.js", "worker.d.ts"]) await rm(packagePath("web", "dist", file));
}

if (import.meta.main) await build();
