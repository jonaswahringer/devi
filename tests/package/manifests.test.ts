import { describe, expect, test } from "bun:test";
import path from "node:path";
import { publint } from "publint";
import { formatMessage } from "publint/utils";
import { packageFolders, packagePath, repoRoot } from "../../scripts/packages.ts";

const manifests = await Promise.all(
  packageFolders.map((folder) => Bun.file(packagePath(folder, "package.json")).json()),
);

test("all packages have the same version and depend on exactly that one", () => {
  const [{ version }] = manifests;
  for (const manifest of manifests) {
    expect(manifest.version).toBe(version);
    for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
      if (name.startsWith("@devi-cache/")) expect(range).toBe(version);
    }
  }
});

test("every package ships the license of the repository", async () => {
  const license = await Bun.file(path.join(repoRoot, "LICENSE")).text();
  for (const [i, folder] of packageFolders.entries()) {
    expect(manifests[i].license).toBe("MIT");
    expect(await Bun.file(packagePath(folder, "LICENSE")).text()).toBe(license);
  }
});

describe("publint", () => {
  for (const [i, folder] of packageFolders.entries()) {
    test(`@devi-cache/${folder}`, async () => {
      const { messages } = await publint({ pkgDir: packagePath(folder), strict: true });
      expect(messages.map((message) => formatMessage(message, manifests[i]))).toEqual([]);
    });
  }
});
