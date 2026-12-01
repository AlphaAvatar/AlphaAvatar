/**
 * The SPKI pin three ways must agree: the Host's (Python `cryptography`, recorded with each
 * certificate in tests/fixtures/certificates.json), Node's X.509 parser, and the iOS transport's
 * own DER walk (as tests/support/spki.ts mirrors it). Certificates: the Host's own (EC P-256),
 * and RSA ones long enough for long-form DER lengths. Public certificates only.
 */
import { X509Certificate, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "@jest/globals";

import { pinOf } from "../support/spki";

const CERTIFICATES = JSON.parse(
  readFileSync(join(__dirname, "../fixtures/certificates.json"), "utf8"),
) as { name: string; pem: string; pin: string }[];

describe("a certificate's SPKI pin", () => {
  it.each(CERTIFICATES.map((certificate) => [certificate.name, certificate] as const))(
    "%s: the same from the Host, from Node and from the iOS transport's walk",
    (_name, certificate) => {
      const parsed = new X509Certificate(certificate.pem);
      const spki = parsed.publicKey.export({ type: "spki", format: "der" });
      const byNode = createHash("sha256").update(spki).digest("base64url");

      expect(byNode).toBe(certificate.pin);
      expect(pinOf(new Uint8Array(parsed.raw))).toBe(certificate.pin);
    },
  );

  it("is no pin at all for what is not a certificate", () => {
    expect(pinOf(new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x01]))).toBeNull();
    expect(pinOf(new Uint8Array([0x30, 0x84, 0xff, 0xff, 0xff, 0xff]))).toBeNull();
    expect(pinOf(new Uint8Array([]))).toBeNull();
  });
});
