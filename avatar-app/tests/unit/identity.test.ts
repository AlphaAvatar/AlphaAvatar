/**
 * The App reading what a Host's identity signs, against vectors the Host's own code made
 * (scripts/protocol/identity_vectors.py: P-256, P1363 signatures): the identifiers it derives,
 * a document and a challenge accepted, and every way they are refused. WebCrypto here, as in a
 * browser; the iOS module's verification is tested against the same vectors
 * (native-transport.test.ts).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "@jest/globals";

import {
  SignedError,
  fingerprintOf,
  hostIdOf,
  readChallenge,
  readDocument,
} from "../../src/protocol";
import {
  testCrypto as eventLoopCrypto,
  webTestCrypto,
} from "../support/fake-hosts";

interface Vectors {
  readonly identity_key: string;
  readonly host_id: string;
  readonly fingerprint: string;
  readonly document: { readonly text: string; readonly signature: string };
  readonly challenge: { readonly text: string; readonly signature: string };
  readonly rejected: readonly {
    readonly why: string;
    readonly identity_key: string;
    readonly text: string;
    readonly signature: string;
  }[];
}

const VECTORS = JSON.parse(
  readFileSync(join(__dirname, "../fixtures/identity-vectors.json"), "utf8"),
) as Vectors;
const ISSUED = Date.parse("2026-12-01T00:00:00Z");
const DOCUMENT = {
  document: VECTORS.document.text,
  signature: VECTORS.document.signature,
};
const CHALLENGE = {
  challenge: VECTORS.challenge.text,
  signature: VECTORS.challenge.signature,
};
const NONCE = "synthetic-nonce-0123456789abcdef";

async function problem(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    if (error instanceof SignedError) return error.problem;
    throw error;
  }
  return "accepted";
}

// Each check with WebCrypto, as a browser has it, and with the Node crypto tests on a FakeClock
// use: both accept and refuse the same vectors.
describe.each([
  ["WebCrypto", webTestCrypto],
  ["Node's crypto, as tests on a fake clock use it", eventLoopCrypto],
])("with %s", (_, testCrypto) => {
  describe("a Host identity", () => {
    it("derives the Host's ID and fingerprint from its key as the Host does", async () => {
      expect(await hostIdOf(VECTORS.identity_key, testCrypto)).toBe(
        VECTORS.host_id,
      );
      expect(await fingerprintOf(VECTORS.identity_key, testCrypto)).toBe(
        VECTORS.fingerprint,
      );
      expect(await hostIdOf("not base64url!", testCrypto)).toBeNull();
    });
  });

  describe("a signed document", () => {
    const check = (
      more: Partial<{
        identityKey: string;
        sequence: number;
        now: number;
      }> = {},
    ) => ({
      identityKey: VECTORS.identity_key,
      sequence: 0,
      now: ISSUED + 3600_000,
      ...more,
    });

    it("is read when the identity key signed it, valid now, no older than one seen", async () => {
      const document = await readDocument(
        DOCUMENT,
        check({ sequence: 7 }),
        testCrypto,
      );
      expect(document).toMatchObject({
        host_id: VECTORS.host_id,
        sequence: 7,
        tls_spki: ["synthetic-tls-spki-pin-not-a-real-one-00000"],
      });
    });

    it.each(
      VECTORS.rejected.map((rejected) => [rejected.why, rejected] as const),
    )("is refused when %s", async (_, rejected) => {
      const answer = { document: rejected.text, signature: rejected.signature };
      expect(
        await problem(
          readDocument(
            answer,
            check({ identityKey: rejected.identity_key }),
            testCrypto,
          ),
        ),
      ).toBe("signature");
    });

    it("is refused expired, not yet valid, replayed after a newer one, or naming another identity", async () => {
      expect(
        await problem(
          readDocument(
            DOCUMENT,
            check({ now: ISSUED + 24 * 3600_000 + 6 * 60_000 }),
            testCrypto,
          ),
        ),
      ).toBe("expired");
      expect(
        await problem(
          readDocument(
            DOCUMENT,
            check({ now: ISSUED + 24 * 3600_000 + 4 * 60_000 }),
            testCrypto,
          ),
        ),
      ).toBe("accepted"); // Within the skew.
      expect(
        await problem(
          readDocument(
            DOCUMENT,
            check({ now: ISSUED - 6 * 60_000 }),
            testCrypto,
          ),
        ),
      ).toBe("not_yet_valid");
      expect(
        await problem(
          readDocument(DOCUMENT, check({ sequence: 8 }), testCrypto),
        ),
      ).toBe("replayed");
      const other = VECTORS.rejected.find(
        (rejected) => rejected.why === "another key",
      )!.identity_key;
      expect(
        await problem(
          readDocument(DOCUMENT, check({ identityKey: other }), testCrypto),
        ),
      ).toBe("signature");
    });
  });

  describe("a signed challenge", () => {
    const check = (
      binding: { tlsSpki: string } | { origin: string },
      nonce = NONCE,
    ) => ({
      identityKey: VECTORS.identity_key,
      hostId: VECTORS.host_id,
      nonce,
      binding,
    });

    it("is read for the nonce sent, bound to the origin reached (on a connection whose key is not seen)", async () => {
      expect(
        await problem(
          readChallenge(
            CHALLENGE,
            check({ origin: "https://192.0.2.10:8091" }),
            testCrypto,
          ),
        ),
      ).toBe("accepted");
      expect(
        await problem(
          readChallenge(
            CHALLENGE,
            check({ origin: "HTTPS://192.0.2.10:8091" }),
            testCrypto,
          ),
        ),
      ).toBe("accepted");
    });

    it("is refused for another nonce (a replay), another origin (a relay), or a TLS key it does not name", async () => {
      expect(
        await problem(
          readChallenge(
            CHALLENGE,
            check(
              { origin: "https://192.0.2.10:8091" },
              "another-nonce-0123456789ab",
            ),
            testCrypto,
          ),
        ),
      ).toBe("nonce");
      expect(
        await problem(
          readChallenge(
            CHALLENGE,
            check({ origin: "https://relay.example" }),
            testCrypto,
          ),
        ),
      ).toBe("binding");
      expect(
        await problem(
          readChallenge(
            CHALLENGE,
            check({ tlsSpki: "synthetic-tls-spki-pin-not-a-real-one-00000" }),
            testCrypto,
          ),
        ),
      ).toBe("binding");
      expect(
        await problem(
          readChallenge(
            {
              ...CHALLENGE,
              challenge: CHALLENGE.challenge.replace(
                "192.0.2.10",
                "192.0.2.11",
              ),
            },
            check({ origin: "https://192.0.2.11:8091" }),
            testCrypto,
          ),
        ),
      ).toBe("signature");
    });
  });
});
