/** With React: an instance from `DeviProvider`, and a note that survives a reload. */
import { DeviProvider, useDevi } from "@devi-cache/react";
import { createDevi } from "@devi-cache/web";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

const devi = createDevi({ name: "usage" });

function Note() {
  const devi = useDevi();
  const [note, setNote] = useState<string>();

  useEffect(() => {
    void devi.get<string>("note").then((entry) => setNote(entry?.value ?? ""));
  }, [devi]);

  function save(text: string) {
    setNote(text);
    void devi.set("note", text);
  }

  if (note === undefined) return null;
  return (
    <label>
      Note <input value={note} onChange={(event) => save(event.target.value)} />
    </label>
  );
}

createRoot(document.getElementById("root")!).render(
  <DeviProvider devi={devi}>
    <main style={{ fontFamily: "system-ui", padding: "1.5rem" }}>
      <p><a href="/">← all examples</a></p>
      <h1>@devi-cache/react</h1>
      <p>Type something and reload the page.</p>
      <Note />
    </main>
  </DeviProvider>,
);
