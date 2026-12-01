/**
 * A Host address that answers with a redirect: nothing the request carries for the chosen Host
 * (its device key, pairing code, token or body) may reach the address it redirects to. The
 * transport refuses to follow, before anything is sent there.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

import { fetchTransport } from "../../src/platform/http";
import { DeviceKey, DeviceToken, HostError } from "../../src/protocol";
import { HostClient } from "../../src/services/hosts/host-client";
import { serve, type Running } from "./support";

const KEY = "redirect-test-device-key-0123456789";
const TOKEN = "redirect-test-device-token-0123456789";
const CODE = "ABCD-EFGH";

async function failure(call: Promise<unknown>): Promise<HostError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof HostError) return error;
    throw error;
  }
  throw new Error("The call succeeded");
}

describe.each([301, 302, 303, 307, 308])("an address answering HTTP %i to another origin", (status) => {
  let elsewhere: Running;
  let redirecting: Running;
  let client: HostClient;

  beforeEach(async () => {
    elsewhere = await serve((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    });
    redirecting = await serve((request, response) => {
      response.writeHead(status, { Location: `${elsewhere.url}${request.url}` }).end();
    });
    client = new HostClient({ baseUrl: redirecting.url, transport: fetchTransport() });
  });

  afterEach(async () => {
    await redirecting.close();
    await elsewhere.close();
  });

  it("never sends a pairing poll's device key there", async () => {
    const error = await failure(client.pollPairing("r1", new DeviceKey(KEY)));

    expect(elsewhere.received).toEqual([]);
    expect(redirecting.received).toHaveLength(1);
    expect(error.kind).toBe("redirected");
    expect(error.transport).toBe(true);
  });

  it("never sends a pairing request's code and device key there", async () => {
    const error = await failure(
      client.requestPairing({
        code: CODE,
        deviceName: "Redirect test",
        deviceKey: new DeviceKey(KEY),
        scopes: ["manage"],
      }),
    );

    expect(elsewhere.received).toEqual([]);
    expect(error.kind).toBe("redirected");
  });

  it("never sends a device token there", async () => {
    const error = await failure(client.withToken(new DeviceToken(TOKEN)).status());

    expect(elsewhere.received).toEqual([]);
    expect(error.kind).toBe("redirected");
  });

  it("says where the address redirects to, without any path or query", async () => {
    const error = await failure(client.identity());

    expect(error.message).toContain(elsewhere.url);
    expect(error.message).not.toContain("/v1/host");
  });
});

describe("an address redirecting within itself", () => {
  let redirecting: Running;

  beforeEach(async () => {
    redirecting = await serve((request, response) => {
      if (request.url === "/v1/host") {
        response.writeHead(308, { Location: "/moved/v1/host" }).end();
      } else {
        response.writeHead(200, { "Content-Type": "application/json" }).end("{}");
      }
    });
  });

  afterEach(async () => {
    await redirecting.close();
  });

  it("is not followed either: the App asks for the address that answers", async () => {
    const client = new HostClient({ baseUrl: redirecting.url, transport: fetchTransport() });
    const error = await failure(client.identity());

    expect(error.kind).toBe("redirected");
    expect(redirecting.received.map((request) => request.url)).toEqual(["/v1/host"]);
  });
});

describe("what a redirect's error says", () => {
  let redirecting: Running;
  let location: string | undefined;

  beforeEach(async () => {
    redirecting = await serve((_request, response) => {
      response.writeHead(302, location === undefined ? {} : { Location: location }).end();
    });
  });

  afterEach(async () => {
    await redirecting.close();
  });

  async function said(given: string | undefined): Promise<string> {
    location = given;
    const client = new HostClient({ baseUrl: redirecting.url, transport: fetchTransport() });
    const error = await failure(client.identity());
    expect(error.kind).toBe("redirected");
    return error.message;
  }

  const TO = (origin: string) => `The address redirects to ${origin}, which is not followed`;
  const UNNAMED = "The address answers with a redirect, which is not followed";

  it.each([
    // A backslash ends the authority, as URL parsing reads it.
    ["https://destination.test\\private-path-secret?query-secret=1", "https://destination.test"],
    // User information, however many @ it holds, is never part of the origin.
    ["https://user:pass@word@destination.test/path-secret", "https://destination.test"],
    ["https://user-secret@destination.test:8443/x?y=secret", "https://destination.test:8443"],
    ["HTTPS://Destination.Test:443/", "https://destination.test"],
    ["//destination.test/path-secret", "http://destination.test"],
  ])("Location %j names %s only", async (given, origin) => {
    const message = await said(given);

    expect(message).toBe(TO(origin));
    expect(message).not.toMatch(/secret|user|pass|word|path|query/i);
  });

  it("names the address's own origin for a relative Location", async () => {
    expect(await said("/elsewhere?token=secret")).toBe(TO(redirecting.url));
  });

  it.each([
    ["no Location", undefined],
    ["a scheme other than HTTP(S)", "ftp://destination.test/path-secret"],
    ["one that does not parse", "http://[::1"],
  ])("names no address for %s", async (_label, given) => {
    expect(await said(given)).toBe(UNNAMED);
  });
});
