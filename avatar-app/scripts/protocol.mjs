// The App's protocol types and validation, generated from the Host's management contract.
//
//   node scripts/protocol.mjs            write src/protocol/generated.ts
//   node scripts/protocol.mjs --check    exit 1 when it is not what the contract generates
//
// The contract (avatar-host/alphaavatar/host/service/management/api/contract.json) is exported
// from the Host's protocol models (scripts/protocol/export.py). This generator reads the subset
// of JSON Schema those models produce and fails on anything else, never leaving a constraint
// out: objects (closed, or open for the bootstrap), records, arrays, strings, enums and
// constants with their lengths, integers and numbers with their bounds, booleans, null, unions
// and references.
// Node's standard library only: no dependency to install, nothing that differs by machine.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONTRACT = join(APP, "..", "avatar-host", "alphaavatar", "host", "service", "management", "api", "contract.json");
const OUT = join(APP, "src", "protocol", "generated.ts");

const KEYWORDS = new Set([
  "$ref",
  "additionalProperties",
  "anyOf",
  "const",
  "default",
  "enum",
  "items",
  "maximum",
  "maxLength",
  "minimum",
  "minItems",
  "minLength",
  "pattern",
  "properties",
  "required",
  "type",
]);

class Unsupported extends Error {}

function fail(where, what) {
  throw new Unsupported(`${where}: ${what}`);
}

const camel = (name) => name[0].toLowerCase() + name.slice(1);
const schemaName = (name) => `${camel(name)}Schema`;
const key = (name) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name));

function referenced(ref, where) {
  const found = /^#\/schemas\/([A-Z][A-Za-z0-9]*)$/.exec(ref);
  if (found === null) fail(where, `a reference other than #/schemas/Name: ${ref}`);
  return found[1];
}

/** Every keyword of `schema` one this generator reads; what each allows is checked where read. */
function known(schema, where) {
  if (schema === null || typeof schema !== "object" || Array.isArray(schema)) fail(where, "not a schema object");
  for (const name of Object.keys(schema)) {
    if (!KEYWORDS.has(name)) fail(where, `unsupported keyword ${JSON.stringify(name)}`);
  }
}

function bounded(expression, schema, where, { integer }) {
  let out = expression;
  for (const [name, method] of [
    ["minimum", "min"],
    ["maximum", "max"],
  ]) {
    if (schema[name] === undefined) continue;
    if (typeof schema[name] !== "number" || (integer && !Number.isInteger(schema[name]))) fail(where, `${name} is not a number`);
    out += `.${method}(${schema[name]})`;
  }
  return out;
}

function only(schema, allowed, where) {
  for (const name of Object.keys(schema)) {
    if (!allowed.includes(name)) fail(where, `${name} with ${JSON.stringify(schema.type ?? schema)}`);
  }
}

/** The zod expression for `schema`; `uses` collects the named schemas it references. */
function expression(schema, where, uses) {
  known(schema, where);
  const keys = Object.keys(schema).filter((name) => name !== "default");
  if (keys.length === 0) return "z.unknown()";

  if (schema.$ref !== undefined) {
    only(schema, ["$ref", "default"], where);
    const name = referenced(schema.$ref, where);
    uses.add(name);
    return schemaName(name);
  }
  if (schema.anyOf !== undefined) {
    only(schema, ["anyOf", "default"], where);
    if (!Array.isArray(schema.anyOf) || schema.anyOf.length < 2) fail(where, "anyOf of fewer than two");
    const isNull = (item) => item !== null && typeof item === "object" && item.type === "null" && Object.keys(item).length === 1;
    const rest = schema.anyOf.filter((item) => !isNull(item));
    const nullable = rest.length < schema.anyOf.length;
    const parts = rest.map((item, index) => expression(item, `${where}.anyOf[${index}]`, uses));
    const joined = parts.length === 1 ? parts[0] : `z.union([${parts.join(", ")}])`;
    return nullable ? `${joined}.nullable()` : joined;
  }
  if (schema.enum !== undefined) {
    only(schema, ["enum", "type", "default"], where);
    if (schema.type !== "string" || !Array.isArray(schema.enum) || schema.enum.length === 0) fail(where, "an enum other than of strings");
    if (!schema.enum.every((value) => typeof value === "string")) fail(where, "an enum other than of strings");
    return `z.enum([${schema.enum.map((value) => JSON.stringify(value)).join(", ")}])`;
  }
  if (schema.const !== undefined) {
    only(schema, ["const", "type", "default"], where);
    const kinds = { string: "string", integer: "number", number: "number", boolean: "boolean" };
    const integral = schema.type !== "integer" || Number.isInteger(schema.const);
    if (kinds[schema.type] === undefined || typeof schema.const !== kinds[schema.type] || !integral) {
      fail(where, "a const whose value is not of its type");
    }
    return `z.literal(${JSON.stringify(schema.const)})`;
  }

  switch (schema.type) {
    case "string": {
      only(schema, ["type", "minLength", "maxLength", "pattern", "default"], where);
      let out = "z.string()";
      for (const [name, method] of [
        ["minLength", "min"],
        ["maxLength", "max"],
      ]) {
        if (schema[name] === undefined) continue;
        if (!Number.isInteger(schema[name])) fail(where, `${name} is not an integer`);
        out += `.${method}(${schema[name]})`;
      }
      if (schema.pattern !== undefined) {
        // Read the same here as the Host's Python reads it: anchored at both ends, and valid
        // as a JavaScript regular expression too; anything else would be read differently.
        const pattern = schema.pattern;
        if (typeof pattern !== "string" || !pattern.startsWith("^") || !pattern.endsWith("$")) {
          fail(where, "a pattern not anchored at both ends");
        }
        try {
          new RegExp(pattern, "u");
        } catch {
          fail(where, "a pattern JavaScript does not read");
        }
        out += `.regex(new RegExp(${JSON.stringify(pattern)}, "u"))`;
      }
      return out;
    }
    case "integer":
      only(schema, ["type", "minimum", "maximum", "default"], where);
      return bounded("z.number().int()", schema, where, { integer: true });
    case "number":
      only(schema, ["type", "minimum", "maximum", "default"], where);
      return bounded("z.number()", schema, where, { integer: false });
    case "boolean":
      only(schema, ["type", "default"], where);
      return "z.boolean()";
    case "null":
      only(schema, ["type"], where);
      return "z.null()";
    case "array": {
      only(schema, ["type", "items", "minItems", "default"], where);
      if (schema.items === undefined) fail(where, "an array without items");
      let out = `z.array(${expression(schema.items, `${where}.items`, uses)})`;
      if (schema.minItems !== undefined) {
        if (!Number.isInteger(schema.minItems)) fail(where, "minItems is not an integer");
        out += `.min(${schema.minItems})`;
      }
      return out;
    }
    case "object":
      return object(schema, where, uses);
    default:
      return fail(where, `type ${JSON.stringify(schema.type)}`);
  }
}

function object(schema, where, uses) {
  only(schema, ["type", "properties", "required", "additionalProperties", "default"], where);
  const extra = schema.additionalProperties;
  if (schema.properties === undefined) {
    if (schema.required !== undefined) fail(where, "required without properties");
    if (extra === undefined || extra === true) return "z.record(z.string(), z.unknown())";
    if (extra === false) return "z.strictObject({})";
    return `z.record(z.string(), ${expression(extra, `${where}.additionalProperties`, uses)})`;
  }

  // Closed or open, said either way: never left to a default that would relax it.
  if (extra !== true && extra !== false) fail(where, "an object with properties that is neither closed nor open");
  const required = new Set(schema.required ?? []);
  for (const name of required) {
    if (!(name in schema.properties)) fail(where, `required ${JSON.stringify(name)} is not a property`);
  }
  const fields = Object.entries(schema.properties).map(([name, property]) => {
    const value = expression(property, `${where}.${name}`, uses);
    return `  ${key(name)}: ${value}${required.has(name) ? "" : ".optional()"},`;
  });
  const make = extra ? "z.looseObject" : "z.strictObject";
  return fields.length === 0 ? `${make}({})` : `${make}({\n${fields.join("\n")}\n})`;
}

/** The named schemas in an order where each follows those it references. */
function ordered(schemas) {
  const built = new Map();
  for (const [name, schema] of Object.entries(schemas)) {
    if (!/^[A-Z][A-Za-z0-9]*$/.test(name)) fail(`schemas.${name}`, "a name that is not an identifier");
    const uses = new Set();
    built.set(name, { code: expression(schema, `schemas.${name}`, uses), uses });
  }
  const out = [];
  const state = new Map();
  const visit = (name, trail) => {
    if (state.get(name) === "done") return;
    if (state.get(name) === "visiting") fail(`schemas.${name}`, `a reference cycle: ${[...trail, name].join(" -> ")}`);
    if (!built.has(name)) fail(`schemas.${trail.at(-1)}`, `a reference to ${name}, which is not defined`);
    state.set(name, "visiting");
    for (const used of [...built.get(name).uses].sort()) visit(used, [...trail, name]);
    state.set(name, "done");
    out.push(name);
  };
  for (const name of [...built.keys()].sort()) visit(name, []);
  return out.map((name) => ({ name, code: built.get(name).code }));
}

function literal(value, indent = "") {
  return JSON.stringify(value, null, 2).replaceAll("\n", `\n${indent}`);
}

export function generate(contract, source) {
  for (const name of ["protocol", "semantic_revision", "bootstrap", "prefix", "headers", "errors", "endpoints", "schemas"]) {
    if (!(name in contract)) fail("contract", `no ${name}`);
  }
  if (!/^[0-9a-f]{16}$/.test(contract.protocol)) fail("contract.protocol", "not 16 hexadecimal digits");

  const schemas = ordered(contract.schemas);
  const answer = (endpoint, part) => {
    const found = endpoint[part];
    if (found === null) return "null";
    if (found === undefined || typeof found.$ref !== "string") fail(`endpoints.${endpoint.id}.${part}`, "not a reference");
    return schemaName(referenced(found.$ref, `endpoints.${endpoint.id}.${part}`));
  };
  const endpoints = contract.endpoints.map((endpoint) => {
    const described = {
      method: endpoint.method,
      path: endpoint.path,
      pathParams: endpoint.path_params,
      headers: endpoint.headers,
      versioned: endpoint.versioned,
      access: endpoint.access,
      status: endpoint.status,
      errors: endpoint.errors,
      idempotency: endpoint.idempotency,
      cancellation: endpoint.cancellation,
    };
    return `  ${JSON.stringify(endpoint.id)}: ${literal(described, "  ")},`;
  });
  const parts = (part) =>
    contract.endpoints.map((endpoint) => `  ${JSON.stringify(endpoint.id)}: ${answer(endpoint, part)},`).join("\n");
  const errors = Object.entries(contract.errors).map(([code, error]) => {
    if (!Number.isInteger(error.status)) fail(`errors.${code}`, "a status that is not an integer");
    return `  ${key(code)}: ${error.status},`;
  });
  const details = Object.entries(contract.errors)
    .filter(([, error]) => error.details !== null)
    .map(([code, error]) => `  ${key(code)}: ${schemaName(referenced(error.details.$ref, `errors.${code}.details`))},`);

  return [
    "// Generated by scripts/protocol.mjs from the Host's management contract:",
    `// ${source}`,
    "// Do not edit: change the Host's protocol models, export the contract",
    "// (scripts/protocol/export.py), then run pnpm protocol.",
    'import { z } from "zod";',
    "",
    "/** The protocol revision this App speaks: the Host's contract, hashed. */",
    `export const PROTOCOL = ${JSON.stringify(contract.protocol)};`,
    `export const SEMANTIC_REVISION = ${contract.semantic_revision};`,
    `export const HELLO_PATH = ${JSON.stringify(contract.bootstrap)};`,
    `export const API_PREFIX = ${JSON.stringify(contract.prefix)};`,
    `export const VERSION_HEADER = ${JSON.stringify(contract.headers.version)};`,
    `export const PROTOCOL_HEADER = ${JSON.stringify(contract.headers.protocol)};`,
    "",
    ...schemas.flatMap(({ name, code }) => [
      `export const ${schemaName(name)} = ${code};`,
      `export type ${name} = z.infer<typeof ${schemaName(name)}>;`,
      "",
    ]),
    "/** Each endpoint: its method, path and parameters, who may call it, its status and refusals. */",
    `export const ENDPOINTS = {\n${endpoints.join("\n")}\n} as const;`,
    "export type EndpointId = keyof typeof ENDPOINTS;",
    "",
    "/** What each endpoint answers. */",
    `export const ANSWERS = {\n${parts("answer")}\n} as const satisfies Record<EndpointId, z.ZodType>;`,
    "",
    "/** What each endpoint reads as its body, if anything. */",
    `export const BODIES = {\n${parts("body")}\n} as const satisfies Record<EndpointId, z.ZodType | null>;`,
    "",
    "/** The status each refusal code answers with. */",
    `export const ERRORS = {\n${errors.join("\n")}\n} as const;`,
    "export type RefusalCode = keyof typeof ERRORS;",
    "",
    "/** The refusals whose details have a shape of their own. */",
    `export const DETAILS = {\n${details.join("\n")}\n} as const;`,
    "",
  ].join("\n");
}

function main(argv) {
  const option = (name) => {
    const index = argv.indexOf(name);
    return index === -1 ? null : argv[index + 1];
  };
  const contractPath = option("--contract") ?? CONTRACT;
  const outPath = option("--out") ?? OUT;
  const source = relative(join(APP, ".."), contractPath).split("\\").join("/");

  let written;
  try {
    written = generate(JSON.parse(readFileSync(contractPath, "utf8")), source);
  } catch (error) {
    if (!(error instanceof Unsupported)) throw error;
    console.error(`The contract has what this generator does not read: ${error.message}`);
    return 1;
  }

  let current = null;
  try {
    current = readFileSync(outPath, "utf8");
  } catch {
    current = null;
  }
  if (argv.includes("--check")) {
    if (current !== written) {
      console.error(`${relative(APP, outPath)} is not what the contract generates: run pnpm protocol`);
      return 1;
    }
    console.log(`${relative(APP, outPath)}: current`);
    return 0;
  }
  if (current !== written) writeFileSync(outPath, written);
  console.log(`${relative(APP, outPath)}: generated`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
