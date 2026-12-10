/**
 * The SPKI pin as the native transport computes it (modules/alphaavatar-transport/apple/
 * SubjectPublicKeyInfo.swift, shared by iOS and macOS), step for step, so that its algorithm can be checked here against
 * Node's X.509 parser and the Host's own pins. It checks the algorithm, not the Swift code: that
 * runs on a Mac only.
 */
import { createHash } from "node:crypto";

interface Element {
  readonly tag: number;
  readonly start: number;
  readonly contents: number;
  readonly end: number;
}

function element(bytes: Uint8Array, start: number, limit: number): Element | null {
  if (start + 2 > limit) return null;
  let length = bytes[start + 1]!;
  let contents = start + 2;
  if ((length & 0x80) !== 0) {
    const count = length & 0x7f;
    if (count < 1 || count > 4 || contents + count > limit) return null;
    length = 0;
    for (const byte of bytes.subarray(contents, contents + count)) length = length * 256 + byte;
    contents += count;
  }
  const end = contents + length;
  if (end > limit) return null;
  return { tag: bytes[start]!, start, contents, end };
}

export function spkiOf(der: Uint8Array): Uint8Array | null {
  const certificate = element(der, 0, der.length);
  if (certificate === null || certificate.tag !== 0x30) return null;
  const tbs = element(der, certificate.contents, certificate.end);
  if (tbs === null || tbs.tag !== 0x30) return null;
  let field = element(der, tbs.contents, tbs.end);
  if (field === null) return null;
  if (field.tag === 0xa0) {
    field = element(der, field.end, tbs.end);
    if (field === null) return null;
  }
  for (let step = 0; step < 5; step += 1) {
    field = element(der, field.end, tbs.end);
    if (field === null) return null;
  }
  return field.tag === 0x30 ? der.subarray(field.start, field.end) : null;
}

export function pinOf(der: Uint8Array): string | null {
  const spki = spkiOf(der);
  return spki === null ? null : createHash("sha256").update(spki).digest("base64url");
}
