/**
 * Installs the tarballs in the Next.js example, builds it for production and visits it.
 * Set DEVI_RECORDING to a folder to keep a video and screenshots.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import path from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { type Consumer, createConsumer, type Server } from "../../scripts/consumer.ts";
import { repoRoot } from "../../scripts/packages.ts";
import { launchChromium } from "../support/chromium.ts";

const recordingFolder = process.env.DEVI_RECORDING;
const size = { width: 720, height: 640 };

let project: Consumer;
let server: Server;
let browser: Browser;
let context: BrowserContext;
let page: Page;
const problems: string[] = [];

beforeAll(async () => {
  browser = await launchChromium();
  project = await createConsumer(path.join(repoRoot, "examples/nextjs"));
  await project.run("next", "build");
  server = await project.serve("next", "start", "--hostname", "127.0.0.1");
  context = await browser.newContext({
    viewport: size,
    recordVideo: recordingFolder ? { dir: recordingFolder, size } : undefined,
  });
  page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) problems.push(message.text());
  });
}, 120_000);

afterAll(async () => {
  await context?.close();
  if (recordingFolder) await page?.video()?.saveAs(path.join(recordingFolder, "demo.webm"));
  if (recordingFolder) await page?.video()?.delete();
  await browser?.close();
  await server?.stop();
  await project?.remove();
});

const titles = () => page.locator("li strong").allTextContents();
const answer = () => page.getByTestId("answer").textContent();

async function screenshot(name: string): Promise<void> {
  if (!recordingFolder) return;
  await page.screenshot({ path: path.join(recordingFolder, `${name}.png`) });
  await page.waitForTimeout(1000); // Time to read it in the video.
}

/** Milliseconds shown on the page: when there was something to see, and when the server answered. */
async function times(): Promise<{ visible: number; answered: number }> {
  const visible = parseInt((await page.getByTestId("visible").textContent())!);
  const answered = parseInt((await answer())!.split("after ")[1]!);
  return { visible, answered };
}

async function waitForAnswer(status: number): Promise<void> {
  await page.getByTestId("answer").getByText(`${status} after`).waitFor({ timeout: 10_000 });
}

const firstPosts = ["Market moves to the main square", "Swimming pool closes for repairs"];

test("the first visit has to wait for the server", async () => {
  await page.goto(server.url);
  await page.getByText("nothing cached yet").waitFor();
  await screenshot("1-first-visit-waiting");
  await waitForAnswer(200);
  expect(await titles()).toEqual(firstPosts);
  const { visible, answered } = await times();
  expect(visible).toBeGreaterThanOrEqual(answered);
  await screenshot("2-first-visit-loaded");
}, 30_000);

test("a reload shows the cache before the server answers 304", async () => {
  await page.getByRole("button", { name: "Reload the page" }).click();
  await page.getByText("waiting…").waitFor();
  await page.locator("li").first().waitFor();
  expect(await answer()).toBe("waiting…");
  expect(await titles()).toEqual(firstPosts);
  await screenshot("3-reload-from-cache");
  await waitForAnswer(304);
  expect(await titles()).toEqual(firstPosts);
  const { visible, answered } = await times();
  expect(visible).toBeLessThan(answered - 1000);
  console.log(`From the cache after ${visible} ms, 304 after ${answered} ms`);
  await screenshot("4-reload-not-modified");
}, 30_000);

test("changed data replaces the cached content when the server answers 200", async () => {
  await page.getByRole("button", { name: "Publish a post" }).click();
  await page.getByText("waiting…").waitFor();
  await page.locator("li").first().waitFor();
  expect(await answer()).toBe("waiting…");
  expect(await titles()).toEqual(firstPosts);
  await screenshot("5-changed-still-cached");
  await waitForAnswer(200);
  const changed = ["Trains run every ten minutes", ...firstPosts];
  expect(await titles()).toEqual(changed);
  await screenshot("6-changed-new-data");

  await page.reload();
  await page.locator("li").first().waitFor();
  expect(await titles()).toEqual(changed);
  await waitForAnswer(304);
}, 30_000);

test("runs in the worker, without errors or warnings in the console", () => {
  expect(page.workers()).toHaveLength(1);
  expect(problems).toEqual([]);
});

test("says so if the server fails, and keeps the cached content", async () => {
  await page.route("**/api/feed", (route) => route.fulfill({ status: 503 }));
  await page.getByRole("button", { name: "Publish a post" }).click();
  await page.getByRole("alert").getByText("Could not publish: HTTP 503").waitFor();
  await page.reload();
  // TanStack Query tries again a few times before it gives up.
  await page.getByRole("alert").getByText("Could not load the current news").waitFor({ timeout: 20_000 });
  expect(await titles()).toContain(firstPosts[0]!);
}, 30_000);
