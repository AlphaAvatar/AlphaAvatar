/**
 * A bundle's Setup form as the Host answers it (`GET /api/setup/bundles/{name}`), read for the
 * pages: what every setting is, from the JSON Schemas the Host gives (its own sections', the
 * Avatar's, and each selected implementation's), never from a list of this App's. A setting is
 * named by the keys leading to it in the configuration (its `path`), as the Host's `values`,
 * `written` and a save's changes name it.
 *
 * - **Declared, not known here.** A field is what its schema declares: its title, description,
 *   type, options, bounds and default; a value outside the options shown is shown as written. A
 *   mapping whose entries one schema types (MCP's servers) shows each entry written as settings
 *   of its own, by its key; adding or removing an entry, and a setting no schema types (a list,
 *   a mapping of texts), are edited in its file's text.
 * - **Masked is not a value.** A value the Host masked (a credential's, a text in a mapping no
 *   model types) is shown as hidden, never as text to edit or send back.
 */
import type { FormSection, PartSettings, SetupForm, WrittenKey } from "../../../../../protocol";

export type Path = readonly string[];

/** What the Host shows in place of a value it does not answer. */
export const MASKS: readonly string[] = ["[redacted]", "[hidden]"];

/** A path as one string: a key for maps and React lists. */
export function keyOf(path: Path): string {
  return JSON.stringify(path);
}

/** Whether `inner` is `outer` or under it. */
export function under(inner: Path, outer: Path): boolean {
  return outer.length <= inner.length && outer.every((key, index) => inner[index] === key);
}

/** The value at `path` in `value` (undefined where none is). */
export function valueAt(value: unknown, path: Path): unknown {
  let found: unknown = value;
  for (const key of path) {
    if (found === null || typeof found !== "object" || Array.isArray(found)) return undefined;
    found = (found as Record<string, unknown>)[key];
  }
  return found;
}

/** Whether `value` is, or holds, a value the Host masked. */
export function masked(value: unknown): boolean {
  if (typeof value === "string") return MASKS.includes(value);
  if (Array.isArray(value)) return value.some(masked);
  if (value !== null && typeof value === "object") return Object.values(value).some(masked);
  return false;
}

/** Two values as JSON says them. */
export function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Where a setting sends its key: a provider's service (no server of one's own), or a server. */
export interface KeyRecipient {
  readonly provider: string | null;
  readonly server: unknown;
}

/**
 * The variable a setting's key is read from as it goes to `provider`'s service from where it
 * sent it before: the key's variable follows where its key is sent. Back to the service the
 * form read (`read`: that provider, no server of one's own), the variable as the form read it
 * (`key`); to any other service, none (null: the provider's own variable). A server's variable is
 * never sent to a provider, nor one provider's to another; the key itself, stored on the Host, is
 * never touched.
 */
export function serviceKey(read: KeyRecipient & { readonly key: unknown }, provider: string | null): unknown {
  return read.server === null && read.provider === provider ? read.key : null;
}

type Schema = Readonly<Record<string, unknown>>;

export type FieldType = "text" | "number" | "integer" | "boolean" | "choice";

/** A setting its schema types as one value. */
export interface FieldNode {
  readonly kind: "field";
  readonly path: Path;
  readonly title: string;
  readonly description: string | null;
  readonly type: FieldType;
  /** A choice's values; a text's offered ones (`custom`: any other may be typed). */
  readonly options: readonly (string | number | boolean)[];
  readonly custom: boolean;
  /** It can be null (unset). */
  readonly nullable: boolean;
  readonly default: unknown;
  readonly minimum: number | null;
  readonly maximum: number | null;
  readonly pattern: string | null;
}

/** Settings under one key, each typed by its schema. */
export interface GroupNode {
  readonly kind: "group";
  readonly path: Path;
  readonly title: string;
  readonly description: string | null;
  readonly children: readonly FormNode[];
}

/** A setting no schema here types as fields (a list, a mapping of entries, a part no installed
 * package serves): edited in its file's text. */
export interface OpaqueNode {
  readonly kind: "opaque";
  readonly path: Path;
  readonly title: string;
  readonly description: string | null;
}

export type FormNode = FieldNode | GroupNode | OpaqueNode;

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

/** `schema` with its `$ref`s followed within `root`'s `$defs`, its own keys over theirs. */
function resolved(schema: Schema, root: Schema): Schema {
  let found = schema;
  for (let depth = 0; typeof found["$ref"] === "string" && depth < 16; depth += 1) {
    const name = (found["$ref"] as string).replace(/^#\/\$defs\//, "");
    const target = (root["$defs"] as Record<string, Schema> | undefined)?.[name];
    if (target === undefined) break;
    const { $ref: _ref, ...own } = found;
    found = { ...target, ...own };
  }
  return found;
}

/** The schemas a value may take, and whether null is one: `anyOf`'s, else its own. */
function variants(schema: Schema, root: Schema): { readonly nullable: boolean; readonly kinds: readonly Schema[] } {
  const listed = (schema["anyOf"] ?? schema["oneOf"]) as readonly Schema[] | undefined;
  if (listed === undefined) return { nullable: schema["type"] === "null", kinds: schema["type"] === "null" ? [] : [schema] };
  const kinds = listed.map((one) => resolved(one, root));
  return { nullable: kinds.some((one) => one["type"] === "null"), kinds: kinds.filter((one) => one["type"] !== "null") };
}

/** The entries `value` holds where it is a mapping as read (none where it is not one: unset, or
 * masked as a whole). */
function entriesOf(value: unknown): readonly string[] {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : [];
}

/** The node a setting at `path` is, by its schema; `parts` its implementations' own settings
 * where they are (their schemas in place of the untyped mapping their section declares);
 * `values`, the configuration as read, for the entries of a mapping each typed alike. */
function nodeOf(schema: Schema, root: Schema, path: Path, parts: ReadonlyMap<string, PartSettings>, values: unknown): FormNode {
  const own = parts.get(keyOf(path));
  if (own !== undefined && own.schema !== null) return nodeOf(own.schema as Schema, own.schema as Schema, path, new Map([...parts].filter(([key]) => key !== keyOf(path))), values);
  const at = resolved(schema, root);
  const title = text(at["title"]) ?? path[path.length - 1] ?? "";
  const description = text(at["description"]);
  if (own !== undefined) return { kind: "opaque", path, title, description };
  const { nullable, kinds } = variants(at, root);
  const one: Schema | null = kinds.length === 1 ? { ...at, ...kinds[0], title: at["title"] ?? kinds[0]!["title"] } : null;
  if (one === null) return { kind: "opaque", path, title, description };
  const properties = one["properties"] as Record<string, Schema> | undefined;
  if (one["type"] === "object" && properties !== undefined) {
    const children = Object.entries(properties).map(([key, child]) => nodeOf(child, root, [...path, key], parts, values));
    return { kind: "group", path, title, description, children };
  }
  // A mapping whose entries one model types: each entry written, by its key, as settings of its
  // own; the mapping itself (an entry added or removed) in its file's text.
  const item = typeof one["additionalProperties"] === "object" ? resolved(one["additionalProperties"] as Schema, root) : null;
  const written = entriesOf(valueAt(values, path));
  if (one["type"] === "object" && item?.["type"] === "object" && item["properties"] !== undefined && written.length > 0) {
    const entries = written.map((key): FormNode => {
      const entry = nodeOf(item, root, [...path, key], parts, values);
      return entry.kind === "group" ? { ...entry, title: key, description: null } : entry;
    });
    return { kind: "group", path, title, description, children: [...entries, { kind: "opaque", path, title, description }] };
  }
  const options = (one["enum"] ?? (one["const"] !== undefined ? [one["const"]] : one["options"])) as readonly (string | number | boolean)[] | undefined;
  const type: FieldType | null =
    one["enum"] !== undefined || one["const"] !== undefined
      ? "choice"
      : one["type"] === "string"
        ? "text"
        : one["type"] === "boolean"
          ? "boolean"
          : one["type"] === "integer"
            ? "integer"
            : one["type"] === "number"
              ? "number"
              : null;
  if (type === null) return { kind: "opaque", path, title, description };
  const bound = (key: string) => (typeof one[key] === "number" ? (one[key] as number) : null);
  return {
    kind: "field",
    path,
    title,
    description,
    type,
    options: options ?? [],
    custom: type === "text" && options !== undefined && one["custom"] === true,
    nullable,
    default: at["default"] ?? one["default"],
    minimum: bound("minimum") ?? bound("exclusiveMinimum"),
    maximum: bound("maximum") ?? bound("exclusiveMaximum"),
    pattern: typeof one["pattern"] === "string" ? (one["pattern"] as string) : null,
  };
}

/** Each section the bundle writes, where (its file), and its settings as their schemas type
 * them: the Host's from its schema, the Avatar's from theirs, each selected implementation's
 * own where it reads them. */
export function sectionNodes(form: SetupForm): readonly { readonly section: FormSection; readonly node: FormNode }[] {
  const parts = new Map(form.settings.map((settings) => [keyOf(settings.path), settings]));
  const host = form.schemas["host"] as Schema | undefined;
  const avatar = form.schemas["avatar"] as Schema | undefined;
  return form.sections.flatMap((section) => {
    const root = section.section === "host" ? host : avatar;
    const schema = section.section === "host" ? host : (avatar?.["properties"] as Record<string, Schema> | undefined)?.[section.section];
    if (root === undefined || schema === undefined) return [];
    return [{ section, node: nodeOf(schema, root, [section.section], parts, form.values) }];
  });
}

/** A setting's location as the Host's checks name it (`voice.stt.init_config.model`): its keys
 * joined by dots. Compared as such, never split, as a key may hold a dot (a task's name). */
export function locationOf(path: Path): string {
  return path.join(".");
}

/** The field at `path` among `nodes` (null: no field types it here). */
export function fieldAt(nodes: readonly FormNode[], path: Path): FieldNode | null {
  for (const node of nodes) {
    if (node.kind === "field" && keyOf(node.path) === keyOf(path)) return node;
    if (node.kind === "group" && under(path, node.path)) {
      const found = fieldAt(node.children, path);
      if (found !== null) return found;
    }
  }
  return null;
}

/** The field among `nodes` whose setting is at `location`, as a check names it (null: none). */
export function fieldAtLocation(nodes: readonly FormNode[], location: string): FieldNode | null {
  for (const node of nodes) {
    if (node.kind === "field" && locationOf(node.path) === location) return node;
    if (node.kind === "group" && location.startsWith(`${locationOf(node.path)}.`)) {
      const found = fieldAtLocation(node.children, location);
      if (found !== null) return found;
    }
  }
  return null;
}

/** The group among `nodes` that holds the setting at `path` itself (an entry of a mapping, by its
 * key; null: none holds it). */
export function groupOf(nodes: readonly FormNode[], path: Path): GroupNode | null {
  for (const node of nodes) {
    if (node.kind !== "group" || !under(path, node.path)) continue;
    if (node.children.some((child) => child.kind === "field" && keyOf(child.path) === keyOf(path))) return node;
    const found = groupOf(node.children, path);
    if (found !== null) return found;
  }
  return null;
}

/** The key written for `path`, with its line (null: none is written, its default read). */
export function writtenAt(form: Pick<SetupForm, "written">, path: Path): WrittenKey | null {
  return form.written.find((key) => keyOf(key.path) === keyOf(path)) ?? null;
}

/** The file a setting at `path` is written in: its section's (null: no section is). */
export function fileOf(form: Pick<SetupForm, "sections">, path: Path): string | null {
  return form.sections.find((section) => section.section === path[0])?.file ?? null;
}
