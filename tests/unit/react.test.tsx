import { expect, spyOn, test } from "bun:test";
import { DeviProvider, useDevi } from "@devi-cache/react";
import { useLocalFirstQuery } from "@devi-cache/react-query";
import { createDevi } from "@devi-cache/web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";

function Item() {
  const { status } = useLocalFirstQuery({
    queryKey: ["item"],
    schema: "unchecked",
    queryFn: () => Promise.reject(new Error("must not run on the server")),
  });
  return <p>{status}</p>;
}

test("renders on a server without touching the cache or the network", () => {
  const warnings = spyOn(console, "warn");
  const html = renderToString(
    <QueryClientProvider client={new QueryClient()}>
      <DeviProvider devi={createDevi()}>
        <Item />
      </DeviProvider>
    </QueryClientProvider>,
  );
  expect(html).toBe("<p>pending</p>");
  expect(warnings).not.toHaveBeenCalled();
});

test("on a server, using the web cache fails with a clear error", async () => {
  await expect(createDevi().get("a")).rejects.toMatchObject({ code: "unavailable" });
});

test("useDevi explains a missing provider", () => {
  function Orphan() {
    useDevi();
    return null;
  }
  expect(() => renderToString(<Orphan />)).toThrow("<DeviProvider>");
});
