/** Installs the tarballs in an empty Vite project without any configuration. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import path from "node:path";
import type { Browser } from "playwright-core";
import { type Consumer, createConsumer, listFiles, type Server } from "../../scripts/consumer.ts";
import { launchChromium } from "../support/chromium.ts";

let project: Consumer;
let browser: Browser;

beforeAll(async () => {
  [project, browser] = await Promise.all([
    createConsumer(path.join(import.meta.dirname, "vite")),
    launchChromium(),
  ]);
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await project?.remove();
});

/** The page counts visits in devi. Returns the counts of two visits and the number of workers. */
async function visitTwice(server: Server) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const visits: (string | null)[] = [];
  for (let visit = 1; visit <= 2; visit++) {
    await page.goto(server.url);
    await page.waitForFunction(
      (visit) =>
        document.querySelector("#visits")?.textContent === String(visit) &&
        document.querySelector("#title")?.textContent === "loaded",
      visit,
      { timeout: 10_000 },
    );
    visits.push(await page.textContent("#visits"));
  }
  const workers = page.workers().length;
  await context.close();
  return { visits, workers };
}

test("the types work", async () => {
  await project.run("tsc");
}, 30_000);

test("the production build works and includes the worker", async () => {
  await project.run("vite", "build");
  const files = await listFiles(path.join(project.directory, "dist"));
  expect(files.some((file) => /worker.*\.js$/.test(file))).toBe(true);
  const server = await project.serve("vite", "preview", "--host", "127.0.0.1");
  try {
    expect(await visitTwice(server)).toEqual({ visits: ["1", "2"], workers: 1 });
  } finally {
    await server.stop();
  }
}, 60_000);

test("the dev server works", async () => {
  const server = await project.serve("vite", "--host", "127.0.0.1");
  try {
    const { visits, workers } = await visitTwice(server);
    expect(visits).toEqual(["1", "2"]);
    console.log(`Vite dev server: ${workers ? "uses the worker" : "falls back to the page"}`);
  } finally {
    await server.stop();
  }
}, 60_000);
