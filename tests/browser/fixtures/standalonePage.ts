/**
 * Page under test: the text shows the state of `localFirst`, the address decides its options.
 * `log` has every text and every call of the fetcher, in order.
 */
import { etagFetch, type FetchContext } from "@devi-cache/core";
import { createDevi } from "@devi-cache/web";
import { z } from "zod";
import { localFirst } from "../../../usage/standalone/localFirst.ts";

const params = new URLSearchParams(location.search);
const devi = createDevi();
const log: string[] = [];
const fetchItem = etagFetch<string>("/api");

function loggedFetch(context: FetchContext<string>) {
  log.push("fetch");
  return fetchItem(context);
}

const item = localFirst(devi, "item", loggedFetch, {
  schema: z.string(),
  timeoutMs: Number(params.get("timeout") ?? 5000),
  retryDelaysMs: params.get("retry") === "never" ? [] : [Number(params.get("retry") ?? 60_000)],
  onChange({ value, error, isLoading }) {
    const status = isLoading ? "loading" : error ? "failed" : "current";
    const text = `${value ?? "-"} ${status}`;
    log.push(text);
    document.getElementById("root")!.textContent = text;
  },
});
Object.assign(globalThis, { devi, item, log });
