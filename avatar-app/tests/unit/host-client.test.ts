import { describe, expect, it } from "@jest/globals";

import { TransportError, type HttpRequest, type HttpTransport } from "../../src/platform/http";
import { DeviceKey, DeviceToken, HostAddressError } from "../../src/protocol";
import { HostError, PROTOCOL, PROTOCOL_HEADER, RELEASE_VERSION, VERSION_HEADER, type HostErrorKind } from "../../src/protocol";
import { HostClient } from "../../src/services/hosts/host-client";

const TOKEN = "device-token-value-that-must-not-leak";
const KEY = "device-key-value-that-must-not-leak";

const IDENTITY = {
  host_id: "0123456789abcdef0123456789abcdef",
  version: "0.6.9",
  url: "http://127.0.0.1:8091",
  tls: false,
  fingerprint: "79CC-80D5-EC05-CD23",
  tls_spki: null,
  pairing: { active: false },
};

/** A transport that records each request and answers from `answer`, or fails as told. */
function scripted(answer: (request: HttpRequest) => { status: number; body: unknown } | Error) {
  const sent: HttpRequest[] = [];
  const transport: HttpTransport = {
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

function client(transport: HttpTransport, token?: string) {
  return new HostClient({
    baseUrl: "http://127.0.0.1:8091",
    transport,
    token: token === undefined ? undefined : new DeviceToken(token),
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
  it("reads the identity without a token, carrying this App's release version and protocol", async () => {
    const { transport, sent } = scripted(() => ({ status: 200, body: IDENTITY }));
    const { identity } = await client(transport, TOKEN).probe();

    expect(identity).toEqual(IDENTITY);
    expect(sent[0]?.headers.Authorization).toBeUndefined();
    expect(sent[0]?.url).toBe("http://127.0.0.1:8091/api/host");
    expect(sent[0]?.headers[VERSION_HEADER]).toBe(RELEASE_VERSION);
    expect(sent[0]?.headers[PROTOCOL_HEADER]).toBe(PROTOCOL);
  });

  it("refuses an answer holding a field its protocol revision does not have", async () => {
    // The revisions matched: a field this App does not know is another contract's, not news.
    const { transport } = scripted(() => ({ status: 200, body: { ...IDENTITY, api: 2 } }));
    const error = await failure(client(transport).probe());

    expect(error.kind).toBe("incompatible");
    expect(error.detail.details).toEqual([{ path: "", code: "unrecognized_keys" }]);
  });

  it("calls an answer it cannot read incompatible, naming where, never what", async () => {
    const odd = { ...IDENTITY, host_id: 42, pairing: { active: "secret-looking-value" } };
    const { transport } = scripted(() => ({ status: 200, body: odd }));
    const error = await failure(client(transport).probe());

    expect(error.kind).toBe("incompatible");
    expect(error.detail.details).toEqual([
      { path: "host_id", code: "invalid_type" },
      { path: "pairing.active", code: "invalid_type" },
    ]);
    expect(JSON.stringify(error.detail)).not.toContain("secret-looking-value");

    const notJson = scripted(() => ({ status: 200, body: "<html>proxy</html>" }));
    expect((await failure(client(notJson.transport).probe())).kind).toBe("incompatible");
  });

  it("sends the token only to the routes that need it, and none without one", async () => {
    const { transport, sent } = scripted(() => ({ status: 401, body: { error: { code: "unauthorized", message: "x", details: null } } }));
    const error = await failure(client(transport).status());

    expect(error.kind).toBe("unauthorized");
    expect(sent).toHaveLength(0); // No token: nothing to ask.

    await failure(client(transport, TOKEN).status());
    expect(sent[0]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });
});

describe("refusals and failures, by kind", () => {
  const CASES: [number, string, HostErrorKind][] = [
    [400, "invalid_request", "invalid_request"],
    [400, "invalid_name", "invalid_request"],
    [401, "unauthorized", "unauthorized"],
    [403, "forbidden", "forbidden"],
    [403, "pairing_refused", "forbidden"],
    [404, "not_found", "not_found"],
    [409, "exists", "conflict"],
    [409, "revision_conflict", "conflict"],
    [409, "avatar_running", "conflict"],
    [409, "avatar_changed", "conflict"],
    [409, "avatar_not_running", "conflict"],
    [409, "operation_in_progress", "conflict"],
    [409, "operation_ended", "conflict"],
    [409, "not_cancellable", "conflict"],
    [409, "pairing_decided", "conflict"],
    [409, "pairing_unavailable", "conflict"],
    [422, "invalid_config_text", "invalid_request"],
    [422, "config_not_yaml", "invalid_request"],
    [422, "invalid_credentials", "invalid_request"],
    [503, "host_stopping", "host_stopping"],
    [500, "internal", "server"],
  ];

  it.each(CASES)("HTTP %i %s is %s", async (status, code, kind) => {
    const details = { revision: "abc" };
    const { transport } = scripted(() => ({ status, body: { error: { code, message: "said", details } } }));
    const error = await failure(client(transport, TOKEN).avatar());

    expect(error).toMatchObject({ kind, message: "said", detail: { status, code, details } });
    expect(error.transport).toBe(false);
  });

  it("names an answer that is not the API's by its status", async () => {
    const gateway = scripted(() => ({ status: 502, body: "Bad gateway" }));
    expect((await failure(client(gateway.transport, TOKEN).avatar())).kind).toBe("server");

    const elsewhere = scripted(() => ({ status: 404, body: "<html>Not here</html>" }));
    expect((await failure(client(elsewhere.transport, TOKEN).avatar())).kind).toBe("incompatible");
  });

  it.each([
    ["network", "unreachable"],
    ["timeout", "timeout"],
    ["aborted", "aborted"],
    ["redirected", "redirected"],
  ] as const)("a %s failure is %s, from the connection", async (failed, kind) => {
    const { transport, sent } = scripted(() => new TransportError(failed, "no answer"));
    const error = await failure(client(transport).probe());

    expect(error.kind).toBe(kind);
    expect(error.transport).toBe(true);
    expect(sent).toHaveLength(1); // Never retried by the client.
  });
});

describe("secrets", () => {
  it("never appear in what the client, its errors or its results print", async () => {
    const { transport, sent } = scripted((request) =>
      request.url.includes("/api/pairing/requests/r1")
        ? { status: 200, body: { id: "r1", state: "approved", device_id: "d1", token: TOKEN } }
        : { status: 403, body: { error: { code: "forbidden", message: "This route needs pair", details: null } } },
    );
    const paired = client(transport, TOKEN);
    const progress = await paired.pollPairing("r1", new DeviceKey(KEY));
    const error = await failure(paired.devices());

    expect(sent[0]?.headers["X-Device-Key"]).toBe(KEY);
    expect(progress.token?.reveal()).toBe(TOKEN);
    for (const printed of [
      JSON.stringify(paired),
      JSON.stringify(progress),
      String(progress.token),
      JSON.stringify(error),
      error.message,
      String(new DeviceKey(KEY)),
    ]) {
      expect(printed).not.toContain(TOKEN);
      expect(printed).not.toContain(KEY);
    }
  });

  it("refuses device keys the Host would refuse", () => {
    expect(() => new DeviceKey("short")).toThrow(RangeError);
    expect(() => new DeviceKey("x".repeat(257))).toThrow(RangeError);
    expect(() => new DeviceToken("")).toThrow(RangeError);
  });
});

describe("the client acts only when called", () => {
  it("sends no request when a call is canceled or the client is dropped: nothing stops the Avatar", async () => {
    const canceled = new AbortController();
    const { transport, sent } = scripted((request) => {
      if (request.signal?.aborted) return new TransportError("aborted", "Canceled");
      return { status: 200, body: { state: "running", run: null, operation: null, status: null, restart_required: false, changed_files: [] } };
    });
    const paired = client(transport, TOKEN);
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
  it("asks /hello with no token and no version, and reads what a newer Host adds to it", async () => {
    const hello = { product: "alphaavatar", version: "9.0.0", protocol: "f".repeat(16), build: { id: "b1", release: null, commit: "x" }, later: 1 };
    const { transport, sent } = scripted(() => ({ status: 200, body: hello }));
    const found = await client(transport, TOKEN).hello();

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
    const error = await failure(client(transport).probe());

    expect(error.kind).toBe("version_mismatch");
    expect(error.detail.versions).toEqual(details);
  });
});
