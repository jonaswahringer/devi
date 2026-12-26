/** Without a framework: write an entry, read it back, and find the one from the last visit. */
import { createDevi } from "@devi-cache/web";

const devi = createDevi({ name: "usage" });

const lastVisit = await devi.get<string>("last-visit");
await devi.set("last-visit", new Date().toLocaleString());

const status = document.getElementById("status")!;
status.textContent = lastVisit
  ? `Your last visit: ${lastVisit.value}`
  : "This is your first visit. Reload the page.";
