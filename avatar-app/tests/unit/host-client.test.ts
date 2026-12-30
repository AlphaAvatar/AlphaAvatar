import { describe, expect, it } from "@jest/globals";

import { TransportError, type HttpRequest, type HttpTransport } from "../../src/platform/http";
import { DeviceCredential, HostAddressError } from "../../src/protocol";
import { HostError, PROTOCOL, PROTOCOL_HEADER, RELEASE_VERSION, VERSION_HEADER, type HostErrorKind } from "../../src/protocol";
import { HostClient } from "../../src/services/hosts/host/connection/host-client";

const CREDENTIAL = "device-credential-value-that-must-not-leak";

/** A signed document as the Host answers it; the client reads its shape, verify.ts the rest. */
const SIGNED = { document: '{"v":1}', signature: "c2lnbmF0dXJl" };

/** A transport that records each request and answers from `answer`, or fails as told. */
function scripted(answer: (request: HttpRequest) => { status: number; body: unknown } | Error) {
  const sent: HttpRequest[] = [];
  const transport: HttpTransport = {
    seesKeys: false,
    async send(request) {
      sent.push(request);
      const reply = answer(request);
      if (reply instanceof Error) throw reply;
      const text = typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body);
      return { status: reply.status, text, tls: null };
    },
  };
  return { transport, sent };
}

function client(transport: HttpTransport, credential?: string) {
  return new HostClient({
    baseUrl: "http://127.0.0.1:8091",
    transport,
    credential: credential === undefined ? undefined : new DeviceCredential(credential),
  });
}

async function failure(call: Promise<unknown>): Promise<HostError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof HostError) return error;
    throw error;
  }
  throw new Error("The call succeeded");
}

describe("a Host address", () => {
  it.each([
    ["http://127.0.0.1:8091", "http://127.0.0.1:8091"],
    ["https://host.example/", "https://host.example"],
    [" HTTPS://host.example:8443/alphaavatar// ", "https://host.example:8443/alphaavatar"],
    ["http://[::1]:8091", "http://[::1]:8091"],
  ])("%s is used as %s", (given, used) => {
    const { transport } = scripted(() => new Error("unused"));
    expect(new HostClient({ baseUrl: given, transport }).baseUrl).toBe(used);
  });

  it.each([
    "127.0.0.1:8091",
    "ftp://host.example",
    "http://user:password@host.example",
    "http://host.example/?q=1",
    "http://host.example/#here",
    "",
  ])("%j is refused before anything is sent", (given) => {
    const { transport, sent } = scripted(() => new Error("unused"));
    expect(() => new HostClient({ baseUrl: given, transport })).toThrow(HostAddressError);
    expect(sent).toHaveLength(0);
  });
});

describe("answers", () => {
  it("reads the signed identity without a credential, carrying this App's release version and protocol", async () => {
    const { transport, sent } = scripted(() => ({ status: 200, body: SIGNED }));
    const { signed } = await client(transport, CREDENTIAL).identity();

    expect(signed).toEqual(SIGNED);
    expect(sent[0]?.headers.Authorization).toBeUndefined();
    expect(sent[0]?.url).toBe("http://127.0.0.1:8091/api/host/identity");
    expect(sent[0]?.headers[VERSION_HEADER]).toBe(RELEASE_VERSION);
    expect(sent[0]?.headers[PROTOCOL_HEADER]).toBe(PROTOCOL);
  });

  it("refuses an answer holding a field its protocol revision does not have", async () => {
    // The revisions matched: a field this App does not know is another contract's, not news.
    const { transport } = scripted(() => ({ status: 200, body: { ...SIGNED, api: 2 } }));
    const error = await failure(client(transport).identity());

    expect(error.kind).toBe("incompatible");
    expect(error.detail.details).toEqual([{ path: "", code: "unrecognized_keys" }]);
  });

  it("calls an answer it cannot read incompatible, naming where, never what", async () => {
    const odd = { document: 42, signature: { value: "secret-looking-value" } };
    const { transport } = scripted(() => ({ status: 200, body: odd }));
    const error = await failure(client(transport).identity());

    expect(error.kind).toBe("incompatible");
    expect(error.detail.details).toEqual([
      { path: "document", code: "invalid_type" },
      { path: "signature", code: "invalid_type" },
    ]);
    expect(JSON.stringify(error.detail)).not.toContain("secret-looking-value");

    const notJson = scripted(() => ({ status: 200, body: "<html>proxy</html>" }));
    expect((await failure(client(notJson.transport).identity())).kind).toBe("incompatible");
  });

  it("sends the credential only to the routes that need it, and none without one", async () => {
    const { transport, sent } = scripted(() => ({ status: 401, body: { error: { code: "unauthorized", message: "x", details: null } } }));
    const error = await failure(client(transport).status());

    expect(error.kind).toBe("unauthorized");
    expect(sent).toHaveLength(0); // No credential: nothing to ask.

    await failure(client(transport, CREDENTIAL).status());
    expect(sent[0]?.headers.Authorization).toBe(`Bearer ${CREDENTIAL}`);
  });
});

describe("refusals and failures, by kind", () => {
  // The kind follows the status; a code decides it only where it says so (host_stopping).
  const CASES: [number, string, HostErrorKind][] = [
    [400, "invalid_request", "invalid_request"],
    [401, "unauthorized", "unauthorized"],
    [403, "pairing_refused", "forbidden"],
    [404, "not_found", "not_found"],
    [409, "revision_conflict", "conflict"],
    [422, "config_not_yaml", "invalid_request"],
    [503, "host_stopping", "host_stopping"],
    [500, "internal", "server"],
  ];

  it.each(CASES)("HTTP %i %s is %s", async (status, code, kind) => {
    const details = { revision: "abc" };
    const { transport } = scripted(() => ({ status, body: { error: { code, message: "said", details } } }));
    const error = await failure(client(transport, CREDENTIAL).avatar());

    expect(error).toMatchObject({ kind, message: "said", detail: { status, code, details } });
    expect(error.transport).toBe(false);
  });

  it("names an answer that is not the API's by its status", async () => {
    const gateway = scripted(() => ({ status: 502, body: "Bad gateway" }));
    expect((await failure(client(gateway.transport, CREDENTIAL).avatar())).kind).toBe("server");

    const elsewhere = scripted(() => ({ status: 404, body: "<html>Not here</html>" }));
    expect((await failure(client(elsewhere.transport, CREDENTIAL).avatar())).kind).toBe("incompatible");
  });

  it.each([
    ["network", "unreachable"],
    ["timeout", "timeout"],
    ["aborted", "aborted"],
    ["redirected", "redirected"],
  ] as const)("a %s failure is %s, from the connection", async (failed, kind) => {
    const { transport, sent } = scripted(() => new TransportError(failed, "no answer"));
    const error = await failure(client(transport).identity());

    expect(error.kind).toBe(kind);
    expect(error.transport).toBe(true);
    expect(sent).toHaveLength(1); // Never retried by the client.
  });
});

describe("addresses with names (Batch 3, Setup)", () => {
  const TEXT = { kind: "profiles", name: "my avatar/plugins/foundation/voice/main", revision: `sha256:${"a".repeat(64)}`, text: "voice: {}\n", editable: true, problem: null };

  it("sends a profile's whole path as its segments, each encoded, never its slashes as %2F", async () => {
    const written = { id: "w1", kind: "config.write", target: {}, state: "running", phase: "writing", progress: null, checks: null, cancellable: false, error: null, key: null, requested_by: { kind: "device", device: "phone" }, created_at: "2026-12-27T00:00:00Z", started_at: null, ended_at: null, revision: 1, result: null };
    const { transport, sent } = scripted((request) => (request.method === "GET" ? { status: 200, body: TEXT } : { status: 202, body: { operation: written } }));
    const paired = client(transport, CREDENTIAL);
    expect(await paired.readConfig("profiles", TEXT.name)).toEqual(TEXT);
    const write = { endpoint: "configs.write", params: { kind: "profiles", name: TEXT.name }, body: { text: "voice: {}\n", base_revision: TEXT.revision } } as const;
    await paired.startOperation(write, "d3JpdGUtcmVxdWVzdC1JRA", null);
    expect(sent.map((request) => [request.method, request.url.replace("http://127.0.0.1:8091", "")])).toEqual([
      ["GET", "/api/configs/profiles/my%20avatar/plugins/foundation/voice/main"],
      ["PUT", "/api/configs/profiles/my%20avatar/plugins/foundation/voice/main"],
    ]);
    expect(JSON.parse(sent[1]!.body!)).toEqual({ text: "voice: {}\n", base_revision: TEXT.revision });
  });

  it("review of fb986d87, item 7: creates a bundle only, never asking the Host to make it the default", async () => {
    const { transport, sent } = scripted(() => ({ status: 201, body: { bundle: "studio", profiles: [], default_bundle: null } }));
    expect(await client(transport, CREDENTIAL).createBundle("studio", "studio")).toEqual({ bundle: "studio", profiles: [], default_bundle: null });
    expect([sent[0]!.method, sent[0]!.url.replace("http://127.0.0.1:8091", "")]).toEqual(["POST", "/api/configs/bundles"]);
    expect(JSON.parse(sent[0]!.body!)).toEqual({ name: "studio", avatar_id: "studio", create_only: true });
  });

  it("keeps a one-segment value one segment: its slash encoded", async () => {
    const { transport, sent } = scripted(() => ({ status: 404, body: { error: { code: "not_found", message: "No such operation" } } }));
    await failure(client(transport, CREDENTIAL).operation("a/b", null));
    expect(sent[0]!.url).toBe("http://127.0.0.1:8091/api/operations/a%2Fb");
  });

  it("refuses an empty, . or .. part before sending anything: an address resolves them to another path", async () => {
    const { transport, sent } = scripted(() => ({ status: 200, body: TEXT }));
    const paired = client(transport, CREDENTIAL);
    for (const name of ["demo/../bundles/x", "./demo", "demo//voice", "demo/", "%2e%2E/x"]) {
      expect((await failure(paired.readConfig("profiles", name))).kind).toBe("invalid_request");
    }
    for (const id of [".", "..", ""]) expect((await failure(paired.operation(id, null))).kind).toBe("invalid_request");
    expect(sent).toEqual([]);
  });
});

describe("pairing v2", () => {
  const PAIRING = {
    id: "AAAAAAAAAAAAAAAAAAAAAA",
    kind: "invitation",
    generation: "g1",
    device_name: "Phone",
    fingerprint: "AAAA-BBBB-CCCC-DDDD",
    comparison_code: "714206",
    credential_sha256: "a".repeat(64),
    scopes: ["manage"],
    state: "pending",
    created_at: "2026-12-01T00:00:00Z",
    expires_at: "2026-12-01T00:10:00Z",
    decided_at: null,
    device_id: null,
  };
  const DEVICE = { id: "d1", name: "Phone", fingerprint: "F", scopes: ["manage"], created_at: "t", confirmed_at: null, last_seen_at: null };

  it("puts the request under the device's own ID with its credential's hash, never the credential", async () => {
    const { transport, sent } = scripted(() => ({ status: 200, body: PAIRING }));
    const credentialSha256 = "a".repeat(64);
    await client(transport, CREDENTIAL).submitPairing(PAIRING.id, { code: "ABCD", deviceName: "Phone", scopes: ["manage"], credentialSha256 });

    expect([sent[0]?.method, sent[0]?.url]).toEqual(["PUT", `http://127.0.0.1:8091/api/pairing/requests/${PAIRING.id}`]);
    expect(JSON.parse(sent[0]!.body!)).toEqual({ code: "ABCD", device_name: "Phone", scopes: ["manage"], credential_sha256: credentialSha256 });
    expect(sent[0]?.headers.Authorization).toBeUndefined();
  });

  it("polls, withdraws, confirms and revokes itself with its credential, each at its own route", async () => {
    const polled = { id: PAIRING.id, state: "approved", comparison_code: "714206", device_id: "d1" };
    const { transport, sent } = scripted((request) =>
      request.url.includes("/devices/self") ? { status: 200, body: { device: DEVICE } } : { status: 200, body: polled },
    );
    const paired = client(transport, CREDENTIAL);
    expect(await paired.pollPairing(PAIRING.id)).toEqual(polled);
    await paired.withdrawPairing(PAIRING.id);
    expect((await paired.confirmSelf()).id).toBe("d1");
    await paired.revokeSelf();

    expect(sent.map((request) => [request.method, request.url.replace("http://127.0.0.1:8091", "")])).toEqual([
      ["GET", `/api/pairing/requests/${PAIRING.id}`],
      ["DELETE", `/api/pairing/requests/${PAIRING.id}`],
      ["POST", "/api/devices/self/confirm"],
      ["DELETE", "/api/devices/self"],
    ]);
    expect(sent.every((request) => request.headers.Authorization === `Bearer ${CREDENTIAL}`)).toBe(true);
    // A change of no fields is JSON all the same: {}, as the Host takes every change.
    for (const change of sent.slice(1)) {
      expect([change.headers["Content-Type"], change.body]).toEqual(["application/json", "{}"]);
    }
    expect([sent[0]?.headers["Content-Type"], sent[0]?.body]).toEqual([undefined, undefined]);
  });

  it("asks the Host to sign a nonce bound to the origin it reaches and the key it saw, with nothing secret", async () => {
    const signed = { challenge: '{"v":1}', signature: "c2ln" };
    const { transport, sent } = scripted(() => ({ status: 200, body: signed }));
    const answer = await client(transport, CREDENTIAL).challenge("n".repeat(43), "http://127.0.0.1:8091", null);
    await client(transport).challenge("n".repeat(43), "https://host.example", "k".repeat(43));

    expect(answer.signed).toEqual(signed);
    expect(sent[0]?.headers.Authorization).toBeUndefined();
    expect(JSON.parse(sent[0]!.body!)).toEqual({ nonce: "n".repeat(43), origin: "http://127.0.0.1:8091" });
    expect(JSON.parse(sent[1]!.body!)).toEqual({ nonce: "n".repeat(43), origin: "https://host.example", tls_spki: "k".repeat(43) });
  });

  it("holds a client to a key: every request carries the pin, its credential kept", async () => {
    const { transport, sent } = scripted(() => ({ status: 200, body: { state: "stopped", run: null, operation: null, status: null, restart_required: false, changed_files: [] } }));
    const held = client(transport).withCredential(new DeviceCredential(CREDENTIAL)).withPin("k".repeat(43));
    await held.avatar();
    expect(held.pin).toBe("k".repeat(43));
    expect(sent[0]?.pin).toBe("k".repeat(43));
    expect(sent[0]?.headers.Authorization).toBe(`Bearer ${CREDENTIAL}`);
  });

  it("observes the identity where the transport can (with nothing but the versions), and says so where it cannot", async () => {
    const { transport } = scripted(() => new Error("unused"));
    expect(await client(transport).observeIdentity()).toBeNull();

    const observed: unknown[] = [];
    const observing: HttpTransport = {
      seesKeys: true,
      send: () => Promise.reject(new Error("unused")),
      observe: async (request) => {
        observed.push(request);
        return { status: 200, text: JSON.stringify(SIGNED), tls: null, spki: "n".repeat(43) };
      },
    };
    const answer = await client(observing, CREDENTIAL).observeIdentity();
    expect(answer).toEqual({ signed: SIGNED, tls: null, spki: "n".repeat(43) });
    expect(observed).toEqual([
      { origin: "http://127.0.0.1:8091", path: "/api/host/identity", version: RELEASE_VERSION, protocol: PROTOCOL, timeoutMs: 5_000, signal: undefined, relay: null },
    ]);
  });
});

describe("secrets", () => {
  it("never appear in what the client, its errors or its results print", async () => {
    const { transport, sent } = scripted((request) =>
      request.url.includes("/api/pairing/requests/r1")
        ? { status: 200, body: { id: "r1", state: "approved", comparison_code: "714206", device_id: "d1" } }
        : { status: 403, body: { error: { code: "forbidden", message: "This route needs pair", details: null } } },
    );
    const paired = client(transport, CREDENTIAL);
    const progress = await paired.pollPairing("r1");
    const error = await failure(paired.devices());

    expect(sent[0]?.headers.Authorization).toBe(`Bearer ${CREDENTIAL}`);
    for (const printed of [JSON.stringify(paired), JSON.stringify(progress), JSON.stringify(error), error.message, String(new DeviceCredential(CREDENTIAL))]) {
      expect(printed).not.toContain(CREDENTIAL);
    }
  });

  it("refuses credentials the Host would refuse", () => {
    expect(() => new DeviceCredential("short")).toThrow(RangeError);
    expect(() => new DeviceCredential("x".repeat(257))).toThrow(RangeError);
    expect(() => new DeviceCredential("")).toThrow(RangeError);
  });
});

describe("the client acts only when called", () => {
  it("sends no request when a call is canceled or the client is dropped: nothing stops the Avatar", async () => {
    const canceled = new AbortController();
    const { transport, sent } = scripted((request) => {
      if (request.signal?.aborted) return new TransportError("aborted", "Canceled");
      return { status: 200, body: { state: "running", run: null, operation: null, status: null, restart_required: false, changed_files: [] } };
    });
    const paired = client(transport, CREDENTIAL);
    await paired.avatar();
    canceled.abort();
    await failure(paired.avatar({ signal: canceled.signal }));

    expect(sent.map((request) => `${request.method} ${request.url}`)).toEqual([
      "GET http://127.0.0.1:8091/api/avatar",
      "GET http://127.0.0.1:8091/api/avatar",
    ]);
  });
});

describe("the bootstrap", () => {
  it("asks /hello with no credential and no version, and reads what a newer Host adds to it", async () => {
    const hello = { product: "alphaavatar", version: "9.0.0", protocol: "f".repeat(16), build: { id: "b1", release: null, commit: "x" }, later: 1 };
    const { transport, sent } = scripted(() => ({ status: 200, body: hello }));
    const found = await client(transport, CREDENTIAL).hello();

    expect(found.hello).toMatchObject({ product: "alphaavatar", version: "9.0.0", protocol: "f".repeat(16) });
    expect(sent[0]?.url).toBe("http://127.0.0.1:8091/hello");
    expect(sent[0]?.headers.Authorization).toBeUndefined();
    expect(sent[0]?.headers[VERSION_HEADER]).toBeUndefined();
    expect(sent[0]?.headers[PROTOCOL_HEADER]).toBeUndefined();
  });

  it("calls only a missing /hello, or a success it cannot read, unconfirmed", async () => {
    for (const answer of [
      { status: 404, body: "404: Not Found" },
      { status: 404, body: { error: { code: "not_found", message: "x", details: null } } },
      { status: 410, body: "Gone" },
      { status: 200, body: { product: "something else", version: "1.0.0", protocol: "x", build: null } },
      { status: 200, body: "<html>proxy</html>" },
    ]) {
      const { transport } = scripted(() => answer);
      expect((await failure(client(transport).hello())).kind).toBe("unconfirmed");
    }
  });

  it("keeps a server error, the Host stopping or a proxy's refusal at /hello what it is: a failure to retry", async () => {
    const cases: [{ status: number; body: unknown }, HostErrorKind][] = [
      [{ status: 500, body: { error: { code: "internal", message: "x", details: null } } }, "server"],
      [{ status: 502, body: "<html>Bad Gateway</html>" }, "server"], // A proxy while the Host restarts
      [{ status: 503, body: "Service Unavailable" }, "server"],
      [{ status: 503, body: { error: { code: "host_stopping", message: "x", details: null } } }, "host_stopping"],
      [{ status: 429, body: "Too Many Requests" }, "incompatible"], // Not a Host's: still not its version
    ];
    for (const [answer, kind] of cases) {
      const { transport } = scripted(() => answer);
      const error = await failure(client(transport).hello());
      expect([error.kind, error.detail.status]).toEqual([kind, answer.status]);
    }
    const { transport } = scripted(() => new TransportError("timeout", "Synthetic"));
    expect((await failure(client(transport).hello())).kind).toBe("timeout");
  });

  it("reads a 426 as a version mismatch, with both sides' versions", async () => {
    const details = { host: { version: "0.0.1", protocol: "a".repeat(16) }, client: { version: RELEASE_VERSION, protocol: PROTOCOL } };
    const { transport } = scripted(() => ({ status: 426, body: { error: { code: "version_mismatch", message: "Upgrade the Host", details } } }));
    const error = await failure(client(transport).identity());

    expect(error.kind).toBe("version_mismatch");
    expect(error.detail.versions).toEqual(details);
  });
});

describe("a relay's route (KD-63)", () => {
  it("is reached through its service: the request to the Host's tunnel name, the service its relay", async () => {
    const hostId = "a".repeat(32);
    const { transport, sent } = scripted(() => ({ status: 200, body: { status: "ok", version: RELEASE_VERSION, protocol: PROTOCOL, host_id: hostId } }));
    const relayed = new HostClient({ baseUrl: `https://relay.example.org:8443/v1/hosts/${hostId}`, transport });
    await relayed.hello().catch(() => undefined);
    expect(sent[0]).toMatchObject({ url: `https://${hostId}.relay.invalid/hello`, relay: { host: "relay.example.org", port: 8443 } });

    const direct = new HostClient({ baseUrl: "https://192.168.1.20:8092", transport });
    await direct.hello().catch(() => undefined);
    expect(sent[1]).toMatchObject({ url: "https://192.168.1.20:8092/hello", relay: null });
  });
});
