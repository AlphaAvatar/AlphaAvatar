/**
 * Records a real Host's answers as the contract tests' fixtures. Run by
 * `pnpm test:integration:record` (which turns recording on, `recordAnswers`), the integration
 * tests write each answer a test saves to tests/contract/fixtures/; `pnpm test:integration`
 * writes none. What differs between runs or machines is made fixed: the Host's
 * ID, identity key, address, home and process, and its signatures (a fixture's are not
 * checked: what it shows is the answers' shape, not a signature).
 */
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { HttpTransport } from "../../../src/platform/http";
import type { RunningHost } from "./host";

/** Whether the answers saved are written (`recordAnswers`). */
let recording = false;
const FIXTURES = resolve(__dirname, "../../contract/fixtures");

export const FIXED = {
  hostId: "abcdefghijklmnopqrstuvwxyz234567",
  identityKey: "fixture-identity-key-not-a-real-one",
  url: "http://127.0.0.1:8091",
  home: "/home/user/.local/share/alphaavatar",
  pid: 4242,
  signature: "fixture-signature-not-a-real-one",
} as const;

interface Exchange {
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly text: string;
}

/** Write the answers each test saves, for this test file's run. */
export function recordAnswers(): void {
  recording = true;
}

export class Recorder {
  #last: Exchange | undefined;

  constructor(private readonly inner: HttpTransport) {}

  readonly transport: HttpTransport = {
    seesKeys: false,
    send: async (request) => {
      const answer = await this.inner.send(request);
      this.#last = { method: request.method, url: request.url, status: answer.status, text: answer.text };
      return answer;
    },
  };

  /** Save the last answer as `<name>.json`, when recording. */
  async save(name: string, host: RunningHost, hostId: string, identityKey: string): Promise<void> {
    if (!recording || this.#last === undefined) return;

    const { method, url, status, text } = this.#last;
    const fixed = (value: string) =>
      value
        .split(host.url)
        .join(FIXED.url)
        .split(host.home)
        .join(FIXED.home)
        .split(hostId)
        .join(FIXED.hostId)
        .split(identityKey)
        .join(FIXED.identityKey);
    const walk = (value: unknown, key?: string): unknown => {
      if (key === "signature" && typeof value === "string") return FIXED.signature;
      if (key === "pid" && typeof value === "number") return FIXED.pid;
      if (typeof value === "string") return fixed(value);
      if (Array.isArray(value)) return value.map((item) => walk(item));
      if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
      }
      return value;
    };

    const fixture = {
      method,
      path: url.slice(host.url.length),
      status,
      body: walk(JSON.parse(text)),
    };
    await writeFile(join(FIXTURES, `${name}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
  }
}
