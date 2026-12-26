import { DeviError } from "./errors.ts";
import { Watchdog } from "./watchdog.ts";

/**
 * Rejects waiting calls when the storage stops answering, so nobody waits forever.
 *
 * The limit is for the storage as a whole and not for each call:
 * the last of many calls may take long, as long as the ones before it get done.
 */
export class CallGuard {
  readonly #limitMs: number;
  readonly #watchdog: Watchdog;
  readonly #waiting = new Set<(error: DeviError) => void>();
  #isStalled = false;

  constructor(limitMs: number) {
    this.#limitMs = limitMs;
    this.#watchdog = new Watchdog(limitMs, () => this.#giveUp());
  }

  /** The storage did not answer in time and has not answered since. */
  get isStalled(): boolean {
    return this.#isStalled;
  }

  /** Settles like `call`, or rejects if the storage stalls. The call itself goes on. */
  watch<R>(call: Promise<R>): Promise<R> {
    return new Promise((resolve, reject) => {
      this.#waiting.add(reject);
      this.#watchdog.start();
      const answered = () => {
        this.#isStalled = false;
        this.#watchdog.reset();
        this.#waiting.delete(reject);
        if (this.#waiting.size === 0) this.#watchdog.stop();
      };
      call.then(
        (result) => (answered(), resolve(result)),
        (error) => (answered(), reject(error)),
      );
    });
  }

  timeoutError(): DeviError {
    return new DeviError("timeout", `The storage has not answered for ${this.#limitMs} ms.`);
  }

  #giveUp(): void {
    this.#isStalled = true;
    const waiting = [...this.#waiting];
    this.#waiting.clear();
    for (const reject of waiting) reject(this.timeoutError());
  }
}
