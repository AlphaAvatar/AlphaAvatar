/**
 * Records a real Host's answers as the contract tests' fixtures. With
 * ALPHAAVATAR_RECORD_FIXTURES=1, `pnpm test:integration` writes each answer the test saves to
 * tests/contract/fixtures/, with what differs between runs or machines made fixed: the Host's
 * ID, address, home and process, and any token.
 */
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { HttpTransport } from "../../../src/platform/http";
import type { RunningHost } from "./host";

const RECORD = process.env.ALPHAAVATAR_RECORD_FIXTURES === "1";
const FIXTURES = resolve(__dirname, "../../contract/fixtures");

export const FIXED = {
  hostId: "0123456789abcdef0123456789abcdef",
  url: "http://127.0.0.1:8091",
  home: "/home/user/.local/share/alphaavatar",
  pid: 4242,
  token: "fixture-device-token-not-a-real-one-000000",
} as const;

interface Exchange {
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly text: string;
}

export class Recorder {
  #last: Exchange | undefined;

  constructor(private readonly inner: HttpTransport) {}

  readonly transport: HttpTransport = {
    send: async (request) => {
      const answer = await this.inner.send(request);
      this.#last = { method: request.method, url: request.url, status: answer.status, text: answer.text };
      return answer;
    },
  };

  /** Save the last answer as `<name>.json`, when recording. */
  async save(name: string, host: RunningHost, hostId: string): Promise<void> {
    if (!RECORD || this.#last === undefined) return;

    const { method, url, status, text } = this.#last;
    const fixed = (value: string) =>
      value.split(host.url).join(FIXED.url).split(host.home).join(FIXED.home).split(hostId).join(FIXED.hostId);
    const walk = (value: unknown, key?: string): unknown => {
      if (key === "token" && typeof value === "string") return FIXED.token;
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
