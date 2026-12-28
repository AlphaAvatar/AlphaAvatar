/**
 * The version check against real Hosts on this machine: one of this checkout, one announcing an
 * older release, and one of this release built from other sources (its version or protocol
 * patched before it starts: tests/integration/support/host.ts). Nothing but /hello reaches a
 * Host of another version: no pairing code, no credential, no request kept on it.
 */
import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport, type HttpRequest, type HttpTransport } from "../../src/platform/http";
import { runtimeLock } from "../../src/platform/storage/lock";
import {
  PROTOCOL,
  PROTOCOL_HEADER,
  RELEASE_VERSION,
  VERSION_HEADER,
  parseInvitation,
  refusal,
  relation,
  versionsOf,
} from "../../src/protocol";
import { HostClient } from "../../src/services/hosts/host/connection/host-client";
import { HostRegistry } from "../../src/services/hosts/host-registry";
import { PairingService, type PairingTarget } from "../../src/services/hosts/add/pairing/pairing";
import { webTestCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { startHost, type OtherBuild, type RunningHost } from "./support/host";

/** Every request sent through it, as sent. */
function recording(): { transport: HttpTransport; sent: HttpRequest[] } {
  const inner = fetchTransport();
  const sent: HttpRequest[] = [];
  return { sent, transport: { seesKeys: false, send: (request) => (sent.push(request), inner.send(request)) } };
}

async function invitation(host: RunningHost): Promise<PairingTarget> {
  const made = await host.local("POST", "/api/pairing/codes");
  expect(made.status).toBe(201);
  const { url, routes, code, generation, identityKey, spki, expiresAt } = parseInvitation((made.json as { invitation: string }).invitation);
  return { kind: "invitation", address: url, routes, code, generation, expected: { identityKey, spki, expiresAt }, deviceName: "Integration test", persistence: "session" };
}

describe("a Host of this checkout", () => {
  let host: RunningHost;

  beforeAll(async () => {
    host = await startHost();
  });

  afterAll(async () => {
    await host?.stop();
  });

  it("says its release and protocol in /hello, which this App reads as its own", async () => {
    const { transport, sent } = recording();
    const { hello } = await new HostClient({ baseUrl: host.url, transport }).hello();

    expect(hello).toMatchObject({ product: "alphaavatar", version: RELEASE_VERSION, protocol: PROTOCOL, build: null });
    expect(relation(versionsOf(hello))).toBe("same");
    expect(sent[0]?.headers).not.toHaveProperty(VERSION_HEADER);
  });

  it("refuses a request without its version (400) or of another protocol (426), saying both", async () => {
    const transport = fetchTransport();
    const url = `${host.url}/api/host/identity`;
    const other = await transport.send({ method: "GET", url, headers: { [VERSION_HEADER]: RELEASE_VERSION, [PROTOCOL_HEADER]: "0".repeat(16) }, timeoutMs: 5_000 });
    const error = refusal(other.status, other.text);
    expect(error.kind).toBe("version_mismatch");
    expect(error.detail.versions).toEqual({
      host: { version: RELEASE_VERSION, protocol: PROTOCOL },
      client: { version: RELEASE_VERSION, protocol: "0".repeat(16) },
    });

    const none = await transport.send({ method: "GET", url, headers: {}, timeoutMs: 5_000 });
    expect(none.status).toBe(400);
    expect(refusal(none.status, none.text).detail.code).toBe("version_required");
  });

  it("refuses a change of remote access from an App of the previous protocol revision (426), changing nothing", async () => {
    const before = (await host.local("GET", "/api/remote/setting")).json as { setting: { revision: number; relay: boolean } };
    const transport = fetchTransport();
    const answer = await transport.send({
      method: "PUT",
      url: `${host.url}/api/remote/setting`,
      headers: { [VERSION_HEADER]: RELEASE_VERSION, [PROTOCOL_HEADER]: PREVIOUS_PROTOCOL, "Content-Type": "application/json" },
      body: JSON.stringify({ access: { nearby: false, outside: false, relay: !before.setting.relay }, base_revision: before.setting.revision, request_id: "cmVxdWVzdC0wMDAwMDAw01" }),
      timeoutMs: 5_000,
    });
    const error = refusal(answer.status, answer.text);
    expect(answer.status).toBe(426);
    expect(error.kind).toBe("version_mismatch");
    expect(error.detail.versions).toEqual({ host: { version: RELEASE_VERSION, protocol: PROTOCOL }, client: { version: RELEASE_VERSION, protocol: PREVIOUS_PROTOCOL } });
    const after = (await host.local("GET", "/api/remote/setting")).json as { setting: { revision: number; relay: boolean } };
    expect(after.setting).toEqual(before.setting); // Nothing changed
  });
});

/** The protocol of semantic revision 6 (before a remote access status said the setting revision
 * fully applied): a Host not updated (or not restarted) since says it; an App of then sends it. */
const PREVIOUS_PROTOCOL = "1138137c22b97428";

const others: [string, OtherBuild, string][] = [
  ["an older release", { version: "0.0.1" }, "host_older"],
  ["this release, built from other sources", { protocol: "0".repeat(16) }, "protocol_differs"],
  ["the previous protocol revision (a Host not updated with this App)", { protocol: PREVIOUS_PROTOCOL }, "protocol_differs"],
];

describe.each(others)("a Host of %s", (_, other, reason) => {
  let host: RunningHost;

  beforeAll(async () => {
    host = await startHost({ other });
  });

  afterAll(async () => {
    await host?.stop();
  });

  it("is named, and gets nothing but /hello when this App pairs with it", async () => {
    const registry = new HostRegistry({
      records: new MemoryRecords(),
      secrets: new MemorySecrets(),
      newId: () => "id-1",
      lock: runtimeLock(`versions-integration-${reason}`),
    });
    await registry.load();
    const { transport, sent } = recording();
    const pairing = new PairingService({
      registry,
      transport,
      crypto: webTestCrypto,
      newKey: (bytes) => randomBytes(bytes).toString("base64url"),
      sha256: async (text) => createHash("sha256").update(text).digest("hex"),
    });
    pairing.attach(); // Its page shown, as when the user pairs
    try {
      await pairing.begin(await invitation(host));
      expect(pairing.snapshot()).toMatchObject({ step: "incompatible", compatibility: { state: "incompatible", reason } });
      expect(sent.map((request) => [request.method, new URL(request.url).pathname])).toEqual([["GET", "/hello"]]);
      expect(sent.every((request) => request.body === undefined && request.headers.Authorization === undefined)).toBe(true);

      const kept = (await host.local("GET", "/api/pairing")).json as { requests: unknown[] };
      expect(kept.requests).toEqual([]);
    } finally {
      await pairing.close();
    }
  });
});
