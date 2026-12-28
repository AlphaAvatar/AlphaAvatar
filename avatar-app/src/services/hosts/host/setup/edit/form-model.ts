/**
 * A bundle's Setup form as the Host answers it (`GET /api/setup/bundles/{name}`), read for the
 * pages: what every setting is, from the JSON Schemas the Host gives (its own sections', the
 * Avatar's, and each selected implementation's), never from a list of this App's. A setting is
 * named by the keys leading to it in the configuration (its `path`), as the Host's `values`,
 * `written` and a save's changes name it.
 *
 * - **Declared, not known here.** A field is what its schema declares: its title, description,
 *   type, options, bounds and default; a value outside the options shown is shown as written. A
 *   setting no schema types (a list, a mapping of entries) is edited in its file's text.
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

/** The node a setting at `path` is, by its schema; `parts` its implementations' own settings
 * where they are (their schemas in place of the untyped mapping their section declares). */
function nodeOf(schema: Schema, root: Schema, path: Path, parts: ReadonlyMap<string, PartSettings>): FormNode {
  const own = parts.get(keyOf(path));
  if (own !== undefined && own.schema !== null) return nodeOf(own.schema as Schema, own.schema as Schema, path, new Map([...parts].filter(([key]) => key !== keyOf(path))));
  const at = resolved(schema, root);
  const title = text(at["title"]) ?? path[path.length - 1] ?? "";
  const description = text(at["description"]);
  if (own !== undefined) return { kind: "opaque", path, title, description };
  const { nullable, kinds } = variants(at, root);
  const one: Schema | null = kinds.length === 1 ? { ...at, ...kinds[0], title: at["title"] ?? kinds[0]!["title"] } : null;
  if (one === null) return { kind: "opaque", path, title, description };
  const properties = one["properties"] as Record<string, Schema> | undefined;
  if (one["type"] === "object" && properties !== undefined) {
    const children = Object.entries(properties).map(([key, child]) => nodeOf(child, root, [...path, key], parts));
    return { kind: "group", path, title, description, children };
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
    return [{ section, node: nodeOf(schema, root, [section.section], parts) }];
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

/** The key written for `path`, with its line (null: none is written, its default read). */
export function writtenAt(form: Pick<SetupForm, "written">, path: Path): WrittenKey | null {
  return form.written.find((key) => keyOf(key.path) === keyOf(path)) ?? null;
}

/** The file a setting at `path` is written in: its section's (null: no section is). */
export function fileOf(form: Pick<SetupForm, "sections">, path: Path): string | null {
  return form.sections.find((section) => section.section === path[0])?.file ?? null;
}
