/**
 * The desktop application's link to this computer's Host, as a test controls it: test data only,
 * never part of the App. Its requests go to a stand-in Host kept on the stand-in network at
 * `SOCKET`, answered as the Host's own user answers over its socket (no credential asked); its
 * management service is what the test sets, and each change is told as the application tells it.
 */
import type { HttpTransport } from "../../src/platform/http";
import type { LocalHostLink, LocalService } from "../../src/platform/desktop";
import type { FakeNetwork } from "./fake-hosts";

/** Where the stand-in network keeps this computer's Host: its socket, never a network address. */
export const SOCKET = "http://socket.test";

export const RUNNING: LocalService = { state: "running", owned: true, problem: null };

export class FakeLocalLink implements LocalHostLink {
  readonly computerName = "Test Mac";
  /** The management service, as the application sees it now. */
  state: LocalService = RUNNING;
  /** What `start` makes of it: running unless the test says otherwise. */
  startsAs: LocalService = RUNNING;
  starts = 0;
  opened = 0;
  readonly #listeners = new Set<() => void>();
  readonly transport: HttpTransport;

  constructor(readonly network: FakeNetwork) {
    network.owners.add(SOCKET);
    this.transport = {
      seesKeys: false,
      send: (request) => {
        const url = new URL(request.url);
        return network.send({ ...request, url: `${SOCKET}${url.pathname}${url.search}` });
      },
    };
  }

  async service(): Promise<LocalService> {
    return this.state;
  }

  async start(): Promise<LocalService> {
    this.starts += 1;
    this.state = this.startsAs;
    return this.state;
  }

  async devicesAndAccess(): Promise<void> {
    this.opened += 1;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The service changed, as the application tells it. */
  change(state: LocalService): void {
    this.state = state;
    this.#listeners.forEach((listener) => listener());
  }

  /** Requests sent over the link. */
  sent(): string[] {
    return this.network.at(SOCKET).map((request) => `${request.method} ${request.path}`);
  }
}
