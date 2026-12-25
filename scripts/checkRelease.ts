/** Lists everything that still blocks a release. Publishes nothing. */
import path from "node:path";
import { packageFolders, packagePath, repoRoot } from "./packages.ts";

const problems: string[] = [];

async function exists(file: string): Promise<boolean> {
  return Bun.file(file).exists();
}

if (!(await exists(path.join(repoRoot, "LICENSE")))) problems.push("LICENSE is missing.");

const licenses = new Set<string | undefined>();
let version = "";
for (const folder of packageFolders) {
  const manifest = await Bun.file(packagePath(folder, "package.json")).json();
  version = manifest.version;
  licenses.add(manifest.license);
  if (!manifest.license) problems.push(`packages/${folder}/package.json names no license.`);
  for (const file of ["LICENSE", "README.md", "dist/index.js"]) {
    if (!(await exists(packagePath(folder, file)))) problems.push(`packages/${folder}/${file} is missing.`);
  }
}
if (licenses.size > 1) problems.push("The packages don't all name the same license.");

const changelog = await Bun.file(path.join(repoRoot, "CHANGELOG.md")).text();
if (!new RegExp(`^## ${RegExp.escape(version)} \\(\\d{4}-\\d{2}-\\d{2}\\)$`, "m").test(changelog)) {
  problems.push(`CHANGELOG.md has no release date for ${version}.`);
}

if (problems.length === 0) {
  console.log(`${version} is ready to release. Go on with RELEASE.md.`);
} else {
  console.error(`${version} is not ready:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
  process.exitCode = 1;
}
