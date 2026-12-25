import { describe, expect, test } from "bun:test";
import { apiFile, readPublicApi } from "../../scripts/api.ts";
import { packageFolders, packagePath } from "../../scripts/packages.ts";

for (const folder of packageFolders) {
  describe(`@devi/${folder}`, () => {
    const api = readPublicApi(folder);

    test("public API is the one recorded in api/ (update: bun run api:update)", async () => {
      expect(api.text).toBe(await Bun.file(apiFile(folder)).text());
    });

    test("README covers every public name", async () => {
      const readme = await Bun.file(packagePath(folder, "README.md")).text();
      const missing = api.names.filter((name) => !new RegExp(`\\b${name}\\b`).test(readme));
      expect(missing).toEqual([]);
    });
  });
}

test("files behind the public entry points can't be imported", async () => {
  const load = (specifier: string) => import(specifier);
  await expect(load("@devi/core/dist/cache.js")).rejects.toThrow();
  await expect(load("@devi/web/dist/indexedDbStore.js")).rejects.toThrow();
});
