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
  if (folder === "web") await bundleWorker();
}

/**
 * Not every bundler follows the imports of a worker file, and without a bundler the browser
 * can't resolve package names in it. So the published worker is a single file without imports.
 */
async function bundleWorker(): Promise<void> {
  await Bun.build({
    entrypoints: [packagePath("web", "src/worker.ts")],
    outdir: packagePath("web", "dist"),
    target: "browser",
    format: "esm",
  });
  await rm(packagePath("web", "dist/worker.d.ts"));
}

if (import.meta.main) await build();
