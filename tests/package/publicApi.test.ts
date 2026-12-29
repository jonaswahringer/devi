import { describe, expect, test } from "bun:test";
import ts from "typescript";
import { type PackageFolder, packageFolders, packagePath } from "../../scripts/packages.ts";

/** The names of everything the package exports, types included. */
function publicNames(folder: PackageFolder): string[] {
  const entry = packagePath(folder, "dist/index.d.ts");
  const program = ts.createProgram([entry], {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
  });
  const checker = program.getTypeChecker();
  const entrySymbol = checker.getSymbolAtLocation(program.getSourceFile(entry)!)!;
  return checker.getExportsOfModule(entrySymbol).map((symbol) => symbol.name);
}

describe("the README covers every public name", () => {
  for (const folder of packageFolders) {
    test(`@devi-cache/${folder}`, async () => {
      const readme = await Bun.file(packagePath(folder, "README.md")).text();
      const missing = publicNames(folder).filter((name) => !new RegExp(`\\b${name}\\b`).test(readme));
      expect(missing).toEqual([]);
    });
  }
});

test("files behind the public entry points can't be imported", async () => {
  const load = (specifier: string) => import(specifier);
  await expect(load("@devi-cache/core/dist/cache.js")).rejects.toThrow();
  await expect(load("@devi-cache/web/dist/indexedDbStore.js")).rejects.toThrow();
});
