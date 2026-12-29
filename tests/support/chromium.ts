import type { Browser } from "playwright-core";
import { chromium } from "playwright-core";

/** A separate headless Chromium with a temporary profile. */
export async function launchChromium(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch (error) {
    const hint = "Is it installed? bunx playwright-core install chromium-headless-shell";
    throw new Error(`Chromium did not start. ${hint}`, { cause: error });
  }
}
