/**
 * The public API of every package as text, one file per package in `api/`.
 *
 * `bun run api:update` writes the files. `bun test` fails if they are out of date,
 * so every change of the public API shows up in the diff.
 */
import path from "node:path";
import ts from "typescript";
import { build } from "./build.ts";
import { type PackageFolder, packageFolders, packagePath, repoRoot } from "./packages.ts";

export function apiFile(folder: PackageFolder): string {
  return path.join(repoRoot, "api", `${folder}.txt`);
}

export interface PublicApi {
  names: string[];
  text: string;
}

export function readPublicApi(folder: PackageFolder): PublicApi {
  const entry = packagePath(folder, "dist/index.d.ts");
  const program = ts.createProgram([entry], {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    skipLibCheck: true,
    types: [],
  });
  const checker = program.getTypeChecker();
  const entrySymbol = checker.getSymbolAtLocation(program.getSourceFile(entry)!)!;
  const symbols = checker.getExportsOfModule(entrySymbol);
  symbols.sort((a, b) => (a.name < b.name ? -1 : 1));
  const declarations = symbols.map((symbol) => printDeclarations(symbol, checker));
  return {
    names: symbols.map((symbol) => symbol.name),
    text: `// Public API of @devi/${folder}. Update with: bun run api:update\n\n${declarations.join("\n\n")}\n`,
  };
}

function printDeclarations(symbol: ts.Symbol, checker: ts.TypeChecker): string {
  const isReexport = (symbol.flags & ts.SymbolFlags.Alias) !== 0;
  const target = isReexport ? checker.getAliasedSymbol(symbol) : symbol;
  const printer = ts.createPrinter({ removeComments: true });
  return target
    .getDeclarations()!
    .map((node) => printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()))
    .join("\n");
}

if (import.meta.main) {
  await build();
  await Promise.all(packageFolders.map((f) => Bun.write(apiFile(f), readPublicApi(f).text)));
}
