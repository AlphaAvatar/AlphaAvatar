/** A clock tests move themselves: its timers fire only when `advance` reaches them. */
import type { Clock } from "../../src/platform/clock";

/** Work tests wait for that runs off the event loop (WebCrypto, on Node's thread pool, which a
 * busy machine slows): `settle` waits for it too. */
const offLoop = { pending: 0 };

export function tracked<T>(work: Promise<T>): Promise<T> {
  offLoop.pending += 1;
  return work.finally(() => {
    offLoop.pending -= 1;
  });
}

/** Let every promise that can settle now settle: until ten turns of the event loop in a row pass
 * with nothing off it still running. */
export async function settle(): Promise<void> {
  for (let round = 0, quiet = 0; quiet < 10; round += 1) {
    if (round > 100_000) throw new Error("Work off the event loop never ended");
    await new Promise((done) => setTimeout(done, 0));
    quiet = offLoop.pending > 0 ? 0 : quiet + 1;
  }
}

export class FakeClock implements Clock {
  #now = Date.parse("2026-12-01T00:00:00Z");
  #next = 1;
  readonly #timers = new Map<number, { readonly at: number; readonly work: () => void }>();

  now(): number {
    return this.#now;
  }

  setTimeout(work: () => void, ms: number): number {
    const id = this.#next;
    this.#next += 1;
    this.#timers.set(id, { at: this.#now + ms, work });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.#timers.delete(handle as number);
  }

  /** Timers set and not yet fired or cleared. */
  get pending(): number {
    return this.#timers.size;
  }

  /** Move time forward by `ms`, firing each timer due on the way, in order, and letting what
   * it starts settle before the next. */
  async advance(ms: number): Promise<void> {
    const end = this.#now + ms;
    for (;;) {
      let due: [number, { at: number; work: () => void }] | undefined;
      for (const timer of this.#timers) {
        if (timer[1].at <= end && (due === undefined || timer[1].at < due[1].at)) due = timer;
      }
      if (due === undefined) break;
      this.#timers.delete(due[0]);
      this.#now = Math.max(this.#now, due[1].at);
      due[1].work();
      await settle();
    }
    this.#now = end;
    await settle();
  }
}
