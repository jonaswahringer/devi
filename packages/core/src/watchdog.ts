/**
 * Several short waits instead of a long one: after the system paused the app, one timer is due
 * at once, although the answers that arrived meanwhile were not delivered yet.
 */
const CHECKS = 4;

/** Calls `onStall` once if there was no sign of life for the whole time limit. */
export class Watchdog {
  readonly #limitMs: number;
  readonly #onStall: () => void;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #silentChecks = 0;

  constructor(limitMs: number, onStall: () => void) {
    this.#limitMs = limitMs;
    this.#onStall = onStall;
  }

  /** Start watching. Does nothing if it already is. */
  start(): void {
    if (this.#timer !== undefined) return;
    this.#silentChecks = 0;
    this.#schedule();
  }

  /** A sign of life: the time limit starts again. The check that is running began before it, so it doesn't count. */
  reset(): void {
    this.#silentChecks = -1;
  }

  stop(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #schedule(): void {
    this.#timer = setTimeout(() => {
      this.#silentChecks += 1;
      if (this.#silentChecks < CHECKS) return this.#schedule();
      this.#timer = undefined;
      this.#onStall();
    }, this.#limitMs / CHECKS);
  }
}
