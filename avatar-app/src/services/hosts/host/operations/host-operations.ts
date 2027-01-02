/**
 * A Host's long operations as this App asks for them and finds what became of them (Batch 3
 * log). One rule throughout: a request is sent once, and a lost answer is read back, never taken
 * for a request that did nothing, and never sent again unless the Host's record proves it was never
 * accepted.
 *
 * - **Asking** takes one snapshot of what is asked, writes it down (`HeldOperations`, its body
 *   as a secret) under a request ID made here with the Host's record of operations as last read,
 *   then sends that same snapshot once, the reading with it. Answered, the operation is followed;
 *   refused, nothing ran and it is let go; unanswered, it is kept, not known.
 * - **Reading back** asks the Host what became of the request ID: its operation (followed from
 *   there), ended with its result no longer kept, or no trace. No trace proves "never accepted"
 *   only beside a reading taken before the request, of the same record, that forgot nothing since
 *   (`never_accepted`): then the same request is sent again, what its path names and its body as
 *   kept, its reading with it: the Host's request is its target too. The Host answers one request ID with one operation, and refuses a copy found nowhere once
 *   its record moved past that reading (`request_expired`), so a first copy arriving late and then
 *   forgotten never runs it twice. Otherwise it is `not_known`: what it acts on (the Avatar) is to
 *   be read as it is now, and asking again is the person's choice.
 * - **Following** waits on the Host for each change until it ends; stopping the wait (a page
 *   left) stops only the wait. Canceling is only ever asked for explicitly.
 */
import { randomKey, sha256Hex } from "../../../../platform/crypto/random";
import { HostError, endedOperationViewSchema, type EndedOperationView, type Journal, type OperationList, type OperationView } from "../../../../protocol";
import type { HostClient, OperationAsk } from "../connection/host-client";
import { sealed, type Concluded, type HeldOperation, type ScopedOperations } from "./held-operations";

const ENDED = new Set<OperationView["state"]>(["succeeded", "failed", "canceled", "interrupted"]);
/** How long one wait on the Host lasts before it is asked again (the Host's own bound is 60). */
const WAIT_SECONDS = 30;

/** The Host as it is now, verified as the one its scope names: `work` runs once against it. */
export interface OperationsPort {
  operate<T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T>;
}

export type Asked =
  /** The Host answered with the operation it started (or had started for this request). */
  | { readonly kind: "accepted"; readonly operation: OperationView; readonly held: HeldOperation }
  /** Its one copy refused, or not sent at all: nothing ran, and it is let go. */
  | { readonly kind: "refused"; readonly code: string; readonly details: unknown }
  /** The Host says its operation ended, and keeps only how (`operation_ended`): its end. */
  | { readonly kind: "ended"; readonly ended: EndedOperationView }
  /** No answer came (or a server error, which says nothing), or a copy was refused while another
   * was sent or answered: what became of the request is not known from this copy. Kept. */
  | { readonly kind: "unknown"; readonly held: HeldOperation }
  /** Sent again it could not be: its body is no longer kept (a session that ended), or it was let
   * go meanwhile. Nothing was sent. */
  | { readonly kind: "unsendable" };

export type Recovered =
  | { readonly kind: "operation"; readonly operation: OperationView }
  /** It ended, and the Host keeps only how: its result is gone. */
  | { readonly kind: "ended"; readonly ended: EndedOperationView }
  /** The record proves it was never accepted: the same request may be sent again. */
  | { readonly kind: "never_accepted" }
  /** No trace, and nothing proves it never ran: `no_reading` (none was taken before it),
   * `other_record` (the Host's record began again since), `forgotten` (the record has since
   * forgotten requests as recent as it). */
  | { readonly kind: "not_known"; readonly why: "no_reading" | "other_record" | "forgotten" };

export function ended(operation: Pick<OperationView, "state">): boolean {
  return ENDED.has(operation.state);
}

/** Whether a request ID the Host has no trace of was never accepted, by the reading taken before
 * it was asked (`before`) and the record as it is now (`now`). */
export function neverAccepted(before: Journal | null, now: Journal): Recovered {
  if (before === null) return { kind: "not_known", why: "no_reading" };
  if (before.epoch !== now.epoch) return { kind: "not_known", why: "other_record" };
  if (now.forgotten_through > before.sequence) return { kind: "not_known", why: "forgotten" };
  return { kind: "never_accepted" };
}

/** A copy's failure: refused by the Host (any 4xx), or never sent, says nothing ran for that copy;
 * sent and unanswered, or a server error: not known. What it says of the request is the held
 * record's to decide (`refused`). */
function failure(error: unknown, sent: boolean): { readonly kind: "refused"; readonly code: string; readonly details: unknown } | null {
  if (error instanceof HostError) {
    const status = error.detail.status;
    if (status !== undefined && status >= 400 && status < 500) return { kind: "refused", code: error.detail.code ?? error.kind, details: error.detail.details };
    if (!sent) return { kind: "refused", code: error.detail.code ?? error.kind, details: null };
    return null;
  }
  return sent ? null : { kind: "refused", code: "unreachable", details: null };
}

export class HostOperations {
  readonly #port: OperationsPort;
  readonly #held: ScopedOperations;
  readonly #newKey: () => string;
  readonly #now: () => number;
  readonly #sha256: (text: string) => Promise<string>;

  constructor(
    port: OperationsPort,
    held: ScopedOperations,
    { newKey = () => randomKey(16), now = Date.now, sha256 = sha256Hex }: { readonly newKey?: () => string; readonly now?: () => number; readonly sha256?: (text: string) => Promise<string> } = {},
  ) {
    this.#port = port;
    this.#held = held;
    this.#newKey = newKey;
    this.#now = now;
    this.#sha256 = sha256;
  }

  /** The requests held for this scope, to read back (a page shown again, the App restarted). */
  held(): Promise<readonly HeldOperation[]> {
    return this.#held.list();
  }

  /** The operations the Host keeps, and where its record stands: the reading to ask with. */
  read(signal: AbortSignal): Promise<OperationList> {
    return this.#port.operate((client, own) => client.operations(null, { signal: own }), signal);
  }

  /** Send one copy of `held` (`ask`, the snapshot it was written down with), its request ID and
   * reading with it, counted before it goes. Its failure says what became of this copy alone:
   * the request is let go only when it was its one copy and nothing answered with its
   * operation (the store decides, as the copies stand then: another sent meanwhile, or answered,
   * keeps it); an operation that ended is its end. */
  async #send(held: HeldOperation, ask: OperationAsk, signal: AbortSignal): Promise<Asked> {
    let sent = false;
    try {
      const operation = await this.#port.operate((client, own) => {
        sent = true; // From here, the Host may have it
        return client.startOperation(ask, held.key, held.reading, { signal: own });
      }, signal);
      // Its operation written down where it can be; if not, it is read back by its request ID.
      await this.#held.answered(held.key, operation.id).catch(() => undefined);
      return { kind: "accepted", operation, held: { ...held, operationId: operation.id } };
    } catch (error) {
      if (error instanceof HostError && error.detail.code === "operation_ended") {
        const end = endedOperationViewSchema.safeParse((error.detail.details as { ended?: unknown } | undefined)?.ended);
        if (end.success) return { kind: "ended", ended: end.data };
      }
      // Its record unreadable now: kept as it was, not known.
      try {
        const refused = failure(error, sent);
        if (refused !== null && (await this.#held.refused(held.key))) return refused;
        const kept = (await this.#held.list()).find((one) => one.key === held.key);
        return { kind: "unknown", held: kept ?? held };
      } catch {
        return { kind: "unknown", held };
      }
    }
  }

  /** Ask the Host of `hostId` for `ask`: one snapshot of it, written down first, then sent once;
   * changing `ask` afterwards changes neither. `reading` is the Host's record as last read
   * (`read`); without one, a lost answer cannot be proved never accepted. Only a write that
   * fails before it is sent throws (nothing was sent); once sent, it is answered. */
  async ask(hostId: string, ask: OperationAsk, reading: Journal | null, signal: AbortSignal, purpose?: string): Promise<Asked> {
    // One snapshot, before anything is awaited: its endpoint, what its path names, its body and
    // reading, kept and sent.
    const endpoint = ask.endpoint;
    const named = "params" in ask ? { params: { ...ask.params } } : {};
    const body = JSON.stringify(ask.body);
    const snapshot = { endpoint, ...named, body: JSON.parse(body) } as OperationAsk;
    const read = reading === null ? null : { epoch: reading.epoch, sequence: reading.sequence, forgotten_through: reading.forgotten_through };
    const key = this.#newKey();
    const askedAt = this.#now();
    const { kept, digest } = await sealed(body, randomKey(16), this.#sha256);
    const owned = purpose === undefined ? {} : { purpose };
    const held: HeldOperation = { hostId, key, endpoint, ...named, bodySha256: digest, reading: read, operationId: null, copies: 1, askedAt, ...owned };
    await this.#held.hold(held, kept);
    return this.#send(held, snapshot, signal);
  }

  /** What became of `held`, read back by its request ID: never sent again from here. */
  async recover(held: HeldOperation, signal: AbortSignal): Promise<Recovered> {
    const answer = await this.#port.operate((client, own) => client.operationRequest(held.key, { signal: own }), signal);
    if (answer.operation !== null) {
      // What the Host answered is the answer: its operation written down where it can be, else
      // read back by its request ID again.
      await this.#held.answered(held.key, answer.operation.id).catch(() => undefined);
      return { kind: "operation", operation: answer.operation };
    }
    if (answer.ended !== null) return { kind: "ended", ended: answer.ended };
    return neverAccepted(held.reading, answer.journal);
  }

  /** Send `held` again, the same request (what its path names and its body as kept, its
   * reading): only after `recover`
   * said `never_accepted`. The Host answers one operation for it however many copies arrive, and
   * refuses a copy once its record moved past the reading; a refused copy sent again never lets
   * the request go (it is `unknown`, as an earlier copy may have run). */
  async resend(held: HeldOperation, signal: AbortSignal): Promise<Asked> {
    const body = await this.#held.body(held);
    if (body === null) return { kind: "unsendable" };
    const counted = await this.#held.again(held.key);
    if (counted === null) return { kind: "unsendable" }; // Let go meanwhile: nothing to send
    const named = counted.params === undefined ? {} : { params: counted.params };
    return this.#send(counted, { endpoint: counted.endpoint, ...named, body: JSON.parse(body) } as OperationAsk, signal);
  }

  /** The operation, waited on until it ends; each change seen by `changed`. Stopping `signal`
   * stops the waiting, never the operation. */
  async follow(operation: OperationView, changed: (operation: OperationView) => void, signal: AbortSignal): Promise<OperationView> {
    let current = operation;
    while (!ended(current)) {
      const seen = current;
      current = await this.#port.operate((client, own) => client.operation(seen.id, { seconds: WAIT_SECONDS, after: seen.revision }, { signal: own }), signal);
      if (current.revision !== seen.revision) changed(current);
    }
    return current;
  }

  /** The operation `id` as the Host has it now (`not_found`: no longer kept whole). */
  operation(id: string, signal: AbortSignal): Promise<OperationView> {
    return this.#port.operate((client, own) => client.operation(id, null, { signal: own }), signal);
  }

  /** Ask the operation to stop, as the person asked: it may still end otherwise. */
  cancel(operationId: string, signal: AbortSignal): Promise<OperationView> {
    return this.#port.operate((client, own) => client.cancelOperation(operationId, { signal: own }), signal);
  }

  /** The body `held` sent, as kept until it is let go (null: no longer kept, a session that
   * ended): what a page that asked it lets go of once it succeeded. */
  body(held: HeldOperation): Promise<string | null> {
    return this.#held.body(held);
  }

  /** How `held` ended, written down before it is let go: from then on only let go. */
  conclude(held: HeldOperation, concluded: Concluded): Promise<void> {
    return this.#held.conclude(held.key, concluded);
  }

  /** What became of `held` is shown: let it go. */
  settle(held: HeldOperation): Promise<void> {
    return this.#held.settle(held.key);
  }
}
