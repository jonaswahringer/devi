declare const process: { env: { NODE_ENV?: string } };

const warned = new Set<string>();

/** Bundlers replace exactly this expression. Without a bundler, browsers have no `process`. */
export function isDevelopment(): boolean {
  try {
    return process.env.NODE_ENV !== "production";
  } catch {
    return false;
  }
}

/** Advice for developers, once for each `id`. Users of the finished app never see it. */
export function warnInDevelopment(id: string, message: string): void {
  if (!isDevelopment() || warned.has(id)) return;
  warned.add(id);
  console.warn(`[devi] ${message}`);
}
