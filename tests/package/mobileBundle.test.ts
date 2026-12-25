import { expect, test } from "bun:test";
import path from "node:path";
import { packagePath, repoRoot } from "../../scripts/packages.ts";

test("the mobile entry pulls in no web code", async () => {
  // Without tree shaking, like Metro, the bundler of Expo.
  const bundle = await Bun.build({
    entrypoints: [packagePath("mobile", "dist/index.js")],
    external: ["expo-sqlite"],
    metafile: true,
  });
  const files = Object.keys(bundle.metafile!.inputs).map((file) => path.resolve(file));
  const packages = new Set(files.map((file) => path.relative(repoRoot, file).split("/")[1]));
  expect([...packages].sort()).toEqual(["core", "mobile"]);

  const code = (await Promise.all(files.map((file) => Bun.file(file).text()))).join("\n");
  expect(code).not.toMatch(/indexedDB|IDB[A-Z]|\bWorker\b|\b(window|document|navigator)\./);
});
