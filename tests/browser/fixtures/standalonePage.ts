/** Page under test: the text shows the state of `localFirst`, the address decides its options. */
import { etagFetch } from "@devi/core";
import { createDevi } from "@devi/web";
import { z } from "zod";
import { localFirst } from "../../../usage/standalone/localFirst.ts";

const params = new URLSearchParams(location.search);
const devi = createDevi();
const item = localFirst(devi, "item", etagFetch<string>("/api"), {
  schema: z.string(),
  timeoutMs: Number(params.get("timeout") ?? 5000),
  retryDelaysMs: [Number(params.get("retry") ?? 60_000)],
  onChange({ value, error, isLoading }) {
    const status = isLoading ? "loading" : error ? "failed" : "current";
    document.getElementById("root")!.textContent = `${value ?? "-"} ${status}`;
  },
});
Object.assign(globalThis, { devi, item });
