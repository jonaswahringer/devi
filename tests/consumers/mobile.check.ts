/** Installs the mobile tarballs and compiles them against the real types of `expo-sqlite`. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { $ } from "bun";
import { type Consumer, createConsumer } from "../../scripts/consumer.ts";

/** The oldest supported version and a current one. */
const expoSqliteVersions = ["15.0.0", "58.0.19"];

let project: Consumer;

beforeAll(async () => {
  project = await createConsumer(path.join(import.meta.dirname, "mobile"));
}, 60_000);
afterAll(() => project?.remove());

test("installs without web packages", async () => {
  const installed = await $`ls ${path.join(project.directory, "node_modules/@devi-cache")}`.text();
  expect(installed.trim().split("\n")).toEqual(["core", "mobile"]);
});

for (const version of expoSqliteVersions) {
  test(`fits the types of expo-sqlite ${version}`, async () => {
    // Only the package itself: installing it would add Expo and React Native.
    const target = path.join(project.directory, "node_modules/expo-sqlite");
    await $`rm -rf ${target}`;
    await mkdir(target);
    await $`npm pack expo-sqlite@${version} --silent --pack-destination ${target}`.quiet();
    await $`tar xzf expo-sqlite-${version}.tgz --strip-components 1`.cwd(target);
    await project.run("tsc");
  }, 60_000);
}
