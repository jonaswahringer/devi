/** Projects outside of this repository that install the packages the way users will. */
import { cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { $ } from "bun";
import { packageFolders, packagePath } from "./packages.ts";

export interface Consumer {
  directory: string;
  /** Run a program from the project's own dependencies. Throws if it fails. */
  run(program: string, ...args: string[]): Promise<string>;
  /** Start a server from the project's own dependencies and wait until it answers. */
  serve(program: string, ...args: string[]): Promise<Server>;
  remove(): Promise<void>;
}

export interface Server {
  url: string;
  stop(): Promise<void>;
}

/**
 * Copy `template` to a temporary folder and install it with npm.
 * Every `@devi/*` dependency comes from a tarball made by `npm pack`. Build the packages first.
 */
export async function createConsumer(template: string): Promise<Consumer> {
  const root = await mkdtemp(path.join(tmpdir(), "devi-consumer-"));
  const directory = path.join(root, "project");
  const remove = () => rm(root, { recursive: true, force: true });
  try {
    await cp(template, directory, { recursive: true, filter: isSource });
    await useTarballs(path.join(directory, "package.json"), await pack(path.join(root, "tarballs")));
    await $`npm install --prefer-offline --no-audit --no-fund --loglevel=error`.cwd(directory).quiet();
  } catch (error) {
    await remove();
    throw error;
  }
  const program = (name: string) => path.join(directory, "node_modules/.bin", name);
  return {
    directory,
    remove,
    run: (name, ...args) => $`${program(name)} ${args}`.cwd(directory).env(cleanEnv).text(),
    serve: (name, ...args) => startServer([program(name), ...args], directory),
  };
}

const cleanEnv = { ...process.env, NODE_ENV: undefined, NEXT_TELEMETRY_DISABLED: "1" };

function isSource(file: string): boolean {
  return !["node_modules", ".next", "dist"].includes(path.basename(file));
}

/** Returns the tarball of every package by package name. */
async function pack(destination: string): Promise<Map<string, string>> {
  await mkdir(destination);
  const tarballs = await Promise.all(
    packageFolders.map(async (folder) => {
      const output = await $`npm pack --json --pack-destination ${destination}`
        .cwd(packagePath(folder))
        .quiet()
        .json();
      const [{ name, filename }] = Object.values(output) as [{ name: string; filename: string }];
      return [name, path.join(destination, filename)] as const;
    }),
  );
  return new Map(tarballs);
}

async function useTarballs(manifestFile: string, tarballs: Map<string, string>): Promise<void> {
  const manifest = await Bun.file(manifestFile).json();
  for (const name of Object.keys(manifest.dependencies)) {
    const tarball = tarballs.get(name);
    if (tarball) manifest.dependencies[name] = `file:${tarball}`;
  }
  await Bun.write(manifestFile, JSON.stringify(manifest, null, 2));
}

async function startServer(command: string[], cwd: string): Promise<Server> {
  const port = await freePort();
  const child = Bun.spawn([...command, "--port", String(port)], {
    cwd,
    env: cleanEnv,
    stdout: "ignore",
    stderr: "inherit",
  });
  const url = `http://127.0.0.1:${port}/`;
  const stop = async () => {
    child.kill();
    await child.exited;
  };
  const deadline = Date.now() + 20_000;
  while (!(await fetch(url).then((response) => response.ok, () => false))) {
    if (child.exitCode !== null || Date.now() > deadline) {
      await stop();
      throw new Error(`${command.join(" ")} did not start.`);
    }
    await Bun.sleep(100);
  }
  return { url, stop };
}

async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const { port } = probe;
  await probe.stop(true);
  return port!;
}

/** All files below a folder, as relative paths. */
export async function listFiles(directory: string): Promise<string[]> {
  return readdir(directory, { recursive: true });
}
