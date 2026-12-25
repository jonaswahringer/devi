"use client";

import type { Devi } from "@devi/core";
import { createContext, type ReactNode, useContext } from "react";

const DeviContext = createContext<Devi | undefined>(undefined);

export interface DeviProviderProps {
  /** Create it once with `createDevi`, outside of any component. */
  devi: Devi;
  children?: ReactNode;
}

/**
 * Makes a devi instance available to the components below it.
 *
 * @example
 * ```tsx
 * import { createDevi } from "@devi/web"; // in Expo apps: "@devi/mobile"
 *
 * const devi = createDevi();
 *
 * <DeviProvider devi={devi}>
 *   <App />
 * </DeviProvider>
 * ```
 */
export function DeviProvider({ devi, children }: DeviProviderProps): ReactNode {
  return <DeviContext.Provider value={devi}>{children}</DeviContext.Provider>;
}

/** The devi instance of the closest {@link DeviProvider}. */
export function useDevi(): Devi {
  const devi = useContext(DeviContext);
  if (!devi) throw new Error("useDevi must be used within a <DeviProvider>.");
  return devi;
}
