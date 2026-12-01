/**
 * The client against answers a real Host gave (recorded by `pnpm test:integration` with
 * ALPHAAVATAR_RECORD_FIXTURES=1; see tests/integration/support/fixtures.ts), validated by the
 * types generated from the Host's contract. The Host's tests validate the same answers against
 * its protocol models (avatar-host/tests/management/test_protocol.py): a Host change the
 * contract does not describe fails on both sides once the fixtures are recorded again.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "@jest/globals";

import type { HttpTransport } from "../../src/platform/http";
import { DeviceKey, DeviceToken, HostError, PROTOCOL, RELEASE_VERSION } from "../../src/protocol";
import { HostClient } from "../../src/services/hosts/host-client";

interface Fixture {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly body: unknown;
}

const DIRECTORY = join(__dirname, "fixtures");

function fixture(name: string): Fixture {
  return JSON.parse(readFileSync(join(DIRECTORY, `${name}.json`), "utf8")) as Fixture;
}

/** A client whose transport answers with the fixture, once, after checking the request. */
function answering(name: string): HostClient {
  const recorded = fixture(name);
  const transport: HttpTransport = {
    async send(request) {
      expect(request.method).toBe(recorded.method);
      expect(request.url.endsWith(recorded.path)).toBe(true);
      return { status: recorded.status, text: JSON.stringify(recorded.body), tls: null };
    },
  };
  return new HostClient({
    baseUrl: "http://127.0.0.1:8091",
    transport,
    token: new DeviceToken("fixture-device-token-not-a-real-one-000000"),
  });
}

const KEY = new DeviceKey("contract-device-key-0123456789abcdef");

async function refused(call: Promise<unknown>): Promise<HostError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof HostError) return error;
    throw error;
  }
  throw new Error("The call succeeded");
}

describe("answers a real Host gave", () => {
  it("are all here", () => {
    expect(readdirSync(DIRECTORY).sort()).toEqual([
      "avatar-failed.json",
      "avatar-stopped.json",
      "configs-default.json",
      "configs-empty.json",
      "error-forbidden.json",
      "error-pairing-refused.json",
      "error-unauthorized.json",
      "host-status.json",
      "identity.json",
      "pairing-poll-approved.json",
      "pairing-poll-pending.json",
      "pairing-request.json",
    ]);
  });

  it("identity", async () => {
    const { identity } = await answering("identity").probe();
    expect(identity).toMatchObject({ version: RELEASE_VERSION, tls: false, pairing: { active: false } });
  });

  it("host status", async () => {
    const status = await answering("host-status").status();
    expect(status).toMatchObject({ version: RELEASE_VERSION, protocol: PROTOCOL, build: null });
    expect(status.avatar.state).toBe("stopped");
    expect(status.operations).toEqual([]);
  });

  it("a stopped Avatar and a failed start", async () => {
    expect((await answering("avatar-stopped").avatar()).run).toBeNull();

    const failed = await answering("avatar-failed").avatar();
    expect(failed.state).toBe("failed");
    expect(failed.run?.failure?.stage).toBe("select application configuration");
    expect(failed.run?.failure?.problems?.action).toEqual(expect.any(String));
  });

  it("configurations, without and with a default bundle", async () => {
    expect((await answering("configs-empty").configs()).default_bundle).toBeNull();

    const configs = await answering("configs-default").configs();
    expect(configs.default_bundle).toBe("demo");
    expect(configs.profiles.length).toBeGreaterThan(0);
  });

  it("a pairing request and its progress, the token wrapped", async () => {
    const request = await answering("pairing-request").requestPairing({
      code: "ABCD-EFGH",
      deviceName: "Contract test",
      deviceKey: KEY,
      scopes: ["manage"],
    });
    expect(request.state).toBe("pending");

    const pending = await answering("pairing-poll-pending").pollPairing(request.id, KEY);
    expect(pending.token).toBeNull();

    const approved = await answering("pairing-poll-approved").pollPairing(request.id, KEY);
    expect(approved.token).toBeInstanceOf(DeviceToken);
    expect(JSON.stringify(approved)).not.toContain("fixture-device-token");
  });

  it("refusals, by kind", async () => {
    expect((await refused(answering("error-unauthorized").status())).kind).toBe("unauthorized");
    expect((await refused(answering("error-forbidden").devices())).kind).toBe("forbidden");

    const wrongCode = await refused(
      answering("error-pairing-refused").requestPairing({
        code: "WRONG-CODE",
        deviceName: "Contract test",
        deviceKey: KEY,
        scopes: ["manage"],
      }),
    );
    expect(wrongCode).toMatchObject({ kind: "forbidden", detail: { code: "pairing_refused" } });
  });
});
