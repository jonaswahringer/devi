/** Beyond this, a time in the future means that the clock was corrected meanwhile. */
const CLOCK_TOLERANCE_MS = 1000;
const STEP_MS = 0.001;

let last = 0;

/**
 * The current time, but every call returns a later one than the call before.
 * So two things that happen within one millisecond still have an order.
 *
 * If the clock is set back while a request runs, a removal after that counts as earlier than the request.
 * That is accepted: other tabs need a time they can compare, and only the clock gives them one.
 */
export function timestamp(): number {
  const now = Date.now();
  const wasSetBack = last > now + CLOCK_TOLERANCE_MS;
  last = wasSetBack ? now : Math.max(now, last + STEP_MS);
  return last;
}

/**
 * The latest time that counts as "already happened". A later one was recorded before
 * the clock was set back, and must not block the cache until the clock catches up.
 */
export function latestPlausible(now: number): number {
  return now + CLOCK_TOLERANCE_MS;
}
