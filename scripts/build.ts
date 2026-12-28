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
}

if (import.meta.main) await build();
