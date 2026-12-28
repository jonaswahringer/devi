import path from "node:path";

export const repoRoot = path.resolve(import.meta.dirname, "..");

/** Every published package, in groups that build at the same time. A group needs the ones before it. */
export const buildOrder = [
  ["core"],
  ["web", "mobile", "react"],
  ["react-query"],
] as const;

export type PackageFolder = (typeof buildOrder)[number][number];

export const packageFolders: readonly PackageFolder[] = buildOrder.flat();

export function packagePath(folder: PackageFolder, ...rest: string[]): string {
  return path.join(repoRoot, "packages", folder, ...rest);
}
