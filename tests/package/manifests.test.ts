import { describe, expect, test } from "bun:test";
import { publint } from "publint";
import { formatMessage } from "publint/utils";
import { packageFolders, packagePath } from "../../scripts/packages.ts";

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

describe("publint", () => {
  for (const [i, folder] of packageFolders.entries()) {
    test(`@devi-cache/${folder}`, async () => {
      const { messages } = await publint({ pkgDir: packagePath(folder), strict: true });
      expect(messages.map((message) => formatMessage(message, manifests[i]))).toEqual([]);
    });
  }
});
