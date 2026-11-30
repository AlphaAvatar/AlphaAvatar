/**
 * A Host address that answers with a redirect: nothing the request carries for the chosen Host
 * (its device key, pairing code, token or body) may reach the address it redirects to. The
 * transport refuses to follow, before anything is sent there.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

import { DeviceKey, DeviceToken, HostClient } from "../../src/clients";
import { fetchTransport } from "../../src/platform/http";
import { HostError } from "../../src/protocol";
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
