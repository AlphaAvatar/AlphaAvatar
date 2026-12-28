/**
 * The client against answers a real Host gave (recorded by `pnpm test:integration` with
 * ALPHAAVATAR_RECORD_FIXTURES=1; see tests/integration/support/fixtures.ts), validated by the
 * types generated from the Host's contract. The Host's tests validate the same answers against
 * its protocol models (avatar-host/tests/management/test_protocol.py): a Host change the
 * contract does not describe fails on both sides once the fixtures are recorded again.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "@jest/globals";

import type { HttpTransport } from "../../src/platform/http";
import { DeviceCredential, HostError, PROTOCOL, RELEASE_VERSION, hostDocumentSchema, challengeSchema } from "../../src/protocol";
import { HostClient } from "../../src/services/hosts/host/connection/host-client";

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
    seesKeys: false,
    async send(request) {
      expect(request.method).toBe(recorded.method);
      expect(request.url.endsWith(recorded.path)).toBe(true);
      return { status: recorded.status, text: JSON.stringify(recorded.body), tls: null };
    },
  };
  return new HostClient({
    baseUrl: "http://127.0.0.1:8091",
    transport,
    credential: new DeviceCredential("fixture-device-credential-not-a-real-one"),
  });
}

/** The request ID a recorded pairing answer is for. */
const recordedId = (name: string) => (fixture(name).body as { id: string }).id;
const SUBMITTED = { code: "ABCD-EFGH", deviceName: "Contract test", scopes: ["manage" as const], credentialSha256: "a".repeat(64) };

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
  it("the signed identity, and a signed challenge, as documents this protocol reads", async () => {
    const { signed } = await answering("identity").identity();
    expect(hostDocumentSchema.parse(JSON.parse(signed.document))).toMatchObject({ v: 1, version: RELEASE_VERSION, protocol: PROTOCOL });

    const challenged = await answering("challenge").challenge("n".repeat(43), "http://127.0.0.1:8091", null);
    expect(challengeSchema.parse(JSON.parse(challenged.signed.challenge))).toMatchObject({ purpose: "alphaavatar.challenge", tls_spki: null });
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

  it("what became of a request ID: its operation, who asked, and where the record stands", async () => {
    const recorded = fixture("operation-request").body as { key: string };
    const answer = await answering("operation-request").operationRequest(recorded.key);
    expect(answer).toMatchObject({ found: "operation", ended: null, operation: { kind: "config.check", key: recorded.key, requested_by: { kind: "device" } } });
    expect(answer.journal.sequence).toBeGreaterThanOrEqual(1);
    expect(answer.journal.forgotten_through).toBe(0);
  });

  it("configurations, without and with a default bundle", async () => {
    expect((await answering("configs-empty").configs()).default_bundle).toBeNull();

    const configs = await answering("configs-default").configs();
    expect(configs.default_bundle).toBe("demo");
    expect(configs.profiles.length).toBeGreaterThan(0);

    // Settings that cannot be read: the bundles listed, no default read, and why.
    const unreadable = await answering("configs-settings-problem").configs();
    expect(unreadable).toMatchObject({ default_bundle: null, settings_problem: expect.stringMatching(/^Settings are not valid YAML: /) });
    expect(unreadable.bundles.map((file) => file.name)).toEqual(["demo"]);
  });

  it("Setup: what the parts can select, a bundle as its form shows it, a save checked, and the last upgrade", async () => {
    expect(await answering("setup-parts").setupParts()).toMatchObject({ installs: false, environment: null });

    const form = await answering("setup-form").setupForm("alpha");
    expect(form.bundle).toBe("alpha");
    expect(form.refused).toEqual([]);
    expect(form.models.some((model) => model.kind === "setting" && model.value === "my-own-transcriber")).toBe(true);
    expect(form.files.map((file) => file.name)).toContain("bundles/alpha");

    const review = await answering("setup-review").reviewSetup("alpha", { revisions: {}, changes: [], profiles: {}, reaches: [] });
    expect(review).toMatchObject({ bundle: "alpha", reaches: ["alpha"] });
    expect(review.files.map((file) => file.name)).toEqual(["profiles/alpha/plugins/foundation/voice/main"]);

    expect(await answering("setup-upgrade").setupUpgrade()).toEqual({ upgrade: null, problem: null });
  });

  it("a pairing request, its progress, the device confirming itself, and a request withdrawn", async () => {
    const id = recordedId("pairing-request");
    expect((await answering("pairing-request").submitPairing(id, SUBMITTED)).state).toBe("pending");
    expect((await answering("pairing-poll-pending").pollPairing(id)).state).toBe("pending");

    const approved = await answering("pairing-poll-approved").pollPairing(id);
    expect(approved.state).toBe("approved");
    expect(approved.device_id).toEqual(expect.any(String));

    const confirmed = await answering("device-confirmed").confirmSelf();
    expect(confirmed.id).toBe(approved.device_id);
    expect(confirmed.confirmed_at).toEqual(expect.any(String));

    const withdrawn = await answering("pairing-withdrawn").withdrawPairing(recordedId("pairing-withdrawn"));
    expect(withdrawn).toMatchObject({ state: "withdrawn", device_id: null });
  });

  it("refusals, by kind", async () => {
    expect((await refused(answering("error-unauthorized").status())).kind).toBe("unauthorized");
    expect((await refused(answering("error-forbidden").devices())).kind).toBe("forbidden");

    const path = (name: string) => fixture(name).path.split("/").at(-1)!;
    const wrongCode = await refused(answering("error-pairing-refused").submitPairing(path("error-pairing-refused"), { ...SUBMITTED, code: "WRONG-CODE" }));
    expect(wrongCode).toMatchObject({ kind: "forbidden", detail: { code: "pairing_refused" } });
    const conflict = await refused(answering("error-request-conflict").submitPairing(path("error-request-conflict"), SUBMITTED));
    expect(conflict).toMatchObject({ kind: "conflict", detail: { code: "request_conflict" } });
    const late = await refused(answering("error-already-approved").withdrawPairing(path("error-already-approved")));
    expect(late).toMatchObject({ kind: "conflict", detail: { code: "already_approved" } });
  });
});
