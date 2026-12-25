import { createDevi } from "@devi/mobile";

export const devi = createDevi({ name: "app", ttl: 60_000, directory: "/cache" });
