/**
 * The App's protocol types are generated from the Host's contract by scripts/protocol.mjs: the
 * file in the repository is what the contract generates, generating is stable, a stale file is
 * caught by --check (as CI runs it), and a schema the generator does not read fails it by name,
 * never generated looser than the contract says.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

import { challengeRequestSchema, formChangeSchema, helloSchema, hostDocumentSchema } from "../../src/protocol";

const APP = join(__dirname, "..", "..");
const CONTRACT = join(APP, "..", "avatar-host", "alphaavatar", "host", "service", "management", "api", "contract.json");
const GENERATED = join(APP, "src", "protocol", "generated.ts");

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "alphaavatar-protocol-"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function generator(...args: string[]) {
  const run = spawnSync(process.execPath, [join(APP, "scripts", "protocol.mjs"), ...args], { encoding: "utf8" });
  return { status: run.status, out: run.stdout, err: run.stderr };
}

/** The contract, changed by `change`, written where the generator reads it. */
function contractWith(change: (contract: Record<string, any>) => void): string {
  const contract = JSON.parse(readFileSync(CONTRACT, "utf8"));
  change(contract);
  const path = join(scratch, "contract.json");
  writeFileSync(path, JSON.stringify(contract));
  return path;
}

describe("the generated protocol", () => {
  it("is what the contract generates, and generating it again changes nothing", () => {
    expect(generator("--check")).toMatchObject({ status: 0 });
    const out = join(scratch, "generated.ts");
    expect(generator("--contract", CONTRACT, "--out", out).status).toBe(0);
    const once = readFileSync(out, "utf8");
    expect(generator("--contract", CONTRACT, "--out", out).status).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(once);
    expect(readFileSync(GENERATED, "utf8").split("\n").slice(4)).toEqual(once.split("\n").slice(4)); // Past its source line
  });

  it("is caught when stale, as CI checks it", () => {
    const out = join(scratch, "generated.ts");
    writeFileSync(out, readFileSync(GENERATED, "utf8").replace('"manage", "pair"', '"manage"'));
    const run = generator("--contract", CONTRACT, "--out", out, "--check");
    expect(run.status).toBe(1);
    expect(run.err).toContain("is not what the contract generates");
  });

  it.each([
    ["a keyword it does not read", (c: Record<string, any>) => (c.schemas.Hello.properties.version.multipleOf = 2), 'schemas.Hello.version: unsupported keyword "multipleOf"'],
    ["a pattern it would read otherwise", (c: Record<string, any>) => (c.schemas.Hello.properties.version.pattern = "[0-9]+"), "schemas.Hello.version: a pattern not anchored at both ends"],
    ["a union it does not read", (c: Record<string, any>) => (c.schemas.Versions.properties.version = { oneOf: [{ type: "string" }] }), 'unsupported keyword "oneOf"'],
    ["an object neither closed nor open", (c: Record<string, any>) => delete c.schemas.Versions.additionalProperties, "neither closed nor open"],
    ["a format", (c: Record<string, any>) => (c.schemas.Versions.properties.version.format = "date-time"), 'unsupported keyword "format"'],
    ["a reference to nothing", (c: Record<string, any>) => (c.schemas.Versions.properties.version = { $ref: "#/schemas/Missing" }), "Missing, which is not defined"],
    ["a revision that is no hash", (c: Record<string, any>) => (c.protocol = "v1"), "contract.protocol"],
  ])("fails on %s, naming where, and writes nothing", (_, change, said) => {
    const out = join(scratch, "generated.ts");
    writeFileSync(out, "unchanged");
    const run = generator("--contract", contractWith(change), "--out", out);
    expect(run.status).toBe(1);
    expect(run.err).toContain(said);
    expect(readFileSync(out, "utf8")).toBe("unchanged");
  });
});

describe("the generated validation", () => {
  it("refuses a field an answer's model does not have, and reads the bootstrap however it grows", () => {
    const document = {
      v: 1,
      host_id: "h",
      identity_key: "k",
      sequence: 1,
      issued_at: "2026-12-01T00:00:00Z",
      expires_at: "2026-12-02T00:00:00Z",
      tls_spki: [],
      routes: ["https://host.example"],
      version: "1.0.0",
      protocol: "0".repeat(16),
    };
    expect(hostDocumentSchema.safeParse(document).success).toBe(true);
    expect(hostDocumentSchema.safeParse({ ...document, api: 1 }).success).toBe(false);
    expect(hostDocumentSchema.safeParse({ ...document, version: undefined }).success).toBe(false);
    expect(hostDocumentSchema.safeParse({ ...document, v: 2 }).success).toBe(false); // A constant, as declared
    expect(hostDocumentSchema.safeParse({ ...document, sequence: 1.5 }).success).toBe(false);
    const hello = { product: "alphaavatar", version: "2.0.0", protocol: "0".repeat(16), build: null };
    expect(helloSchema.safeParse({ ...hello, newer: true }).success).toBe(true);
    expect(helloSchema.safeParse({ ...hello, product: "other" }).success).toBe(false);
  });

  it("keeps a request's lengths and patterns as the Host's model bounds them", () => {
    expect(challengeRequestSchema.safeParse({ nonce: "n".repeat(22), tls_spki: "k".repeat(43) }).success).toBe(true);
    expect(challengeRequestSchema.safeParse({ nonce: "n".repeat(22), tls_spki: "k".repeat(42) }).success).toBe(false);
    expect(challengeRequestSchema.safeParse({ nonce: "n".repeat(22), tls_spki: `${"k".repeat(42)}=` }).success).toBe(false);
    expect(challengeRequestSchema.safeParse({ nonce: "n".repeat(22) }).success).toBe(true);
    expect(challengeRequestSchema.safeParse({ nonce: "n".repeat(21) }).success).toBe(false);
    expect(challengeRequestSchema.safeParse({ nonce: "n".repeat(129) }).success).toBe(false);
    expect(challengeRequestSchema.safeParse({ nonce: "n".repeat(22), origin: "o".repeat(513) }).success).toBe(false);
    expect(formChangeSchema.safeParse({ path: ["voice"], remove: true }).success).toBe(true);
    expect(formChangeSchema.safeParse({ path: [], remove: true }).success).toBe(false); // At least one item
  });
});
