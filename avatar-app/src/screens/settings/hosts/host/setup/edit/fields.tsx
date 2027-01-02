/**
 * The editors of a Setup form's settings, each as the Host declares it: a field by its schema
 * (a switch, a choice, a text with the values offered and any other, a number within its bounds),
 * a task's provider and model (any model a server names typed as it is), a value Setup asks, a
 * server of one's own with the variable holding its key, a capability, a section's profile. What
 * is typed is checked here only as its schema says; whether it loads is the Host's check. A
 * masked value is shown as hidden, never as text to edit.
 *
 * A choice is made in the shared picker (`PickerField`): the field's own options only, written
 * once one is chosen, nothing as the panel is browsed or closed; a model by its provider first,
 * written with it once one of that provider's models is chosen. What is typed (a text, a value of
 * one's own, a server of one's own) is typed in an edit panel and written only by its Use this
 * value: never as it is typed, as a field is left or as the panel closes.
 */
import { createContext, useContext, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { ButtonRow } from "../../../../../../components/content/blocks";
import { Button, Toggle } from "../../../../../../components/controls/inputs";
import { PickerField, type PickEditor, type PickLevel, type PickList, type PickOption } from "../../../../../../components/controls/picker";
import { RowGroup } from "../../../../../../components/controls/settings-rows";
import { localized, useLanguage, useText, type Language, type Messages } from "../../../../../../i18n";
import type { AskedSetting, FormPart, ProfileChoice, ServerSetting, SetupForm, SetupSwitch, Shown, TaskModel } from "../../../../../../protocol";
import type { FieldNode, Path } from "../../../../../../services/hosts/host/setup/edit/form-model";
import type { FormRead } from "../../../../../../services/hosts/host/setup/edit/setup-editor";
import { masked, serviceKey } from "../../../../../../services/react";
import { colors, space, type } from "../../../../../../theme";

type Words = Messages["editing"];

/** A value as shown: text for any scalar, the default's said where none is set. */
export function shown(value: unknown, t: Words, fallback?: unknown): string {
  if (masked(value)) return t.hidden;
  if (value === undefined || value === null) return fallback === undefined || fallback === null ? t.unset : t.asDefault(String(fallback));
  if (typeof value === "boolean") return value ? t.yes : t.no;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Why `text` is not a value the field takes, as its schema bounds it (null: it takes it). */
export function fieldProblem(node: FieldNode, text: string, t: Words): string | null {
  if (text === "") return node.nullable ? null : t.problems.required;
  if (node.type === "number" || node.type === "integer") {
    const number = Number(text);
    if (!Number.isFinite(number)) return t.problems.number;
    if (node.type === "integer" && !Number.isInteger(number)) return t.problems.integer;
    if (node.minimum !== null && number < node.minimum) return t.problems.minimum(node.minimum);
    if (node.maximum !== null && number > node.maximum) return t.problems.maximum(node.maximum);
    return null;
  }
  if (node.pattern !== null) {
    try {
      if (!new RegExp(node.pattern, "u").test(text)) return t.problems.pattern;
    } catch {
      return null; // A pattern this platform cannot read is the Host's check alone
    }
  }
  return null;
}

/** `text` as the value the field takes: a number for a number's, null for an empty nullable. */
export function parsed(node: FieldNode, text: string): unknown {
  if (text === "" && node.nullable) return null;
  return node.type === "number" || node.type === "integer" ? Number(text) : text;
}

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;

/** Why `text` is not a server address Setup takes (null: it takes it): http or https, no
 * credentials, query or fragment, a port in range; https where `remoteHttps` and not this
 * machine. */
export function serverProblem(text: string, remoteHttps: boolean, t: Words): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return t.problems.url;
  }
  const port = url.port === "" ? null : Number(url.port);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash || (port !== null && (port < 1 || port > 65535))) return t.problems.url;
  if (remoteHttps && url.protocol === "http:" && !LOOPBACK.test(url.hostname)) return t.problems.https;
  return null;
}

/** Why `text` is not a variable's name (null: it is one). */
export function variableProblem(text: string, t: Words): string | null {
  return /^[A-Z][A-Z0-9_]*$/.test(text) ? null : t.problems.variable;
}

/** No value: a choice's "Not set", apart from any option's own ID. */
const UNSET = "\u0000unset";

/** Where a field's options come from, as the form stands: read (what it offers), being read
 * again (its last reading shown meanwhile), or not read now (read again as asked). */
export type PickSource = { readonly state: "read" } | { readonly state: "reading" } | { readonly state: "failed"; readonly retry: () => void };

const READ: PickSource = { state: "read" };

/** Where the options stand for every field under it (a page's form), unless a field is given its
 * own. */
const SourceContext = createContext<PickSource>(READ);
export const PickSourceProvider = SourceContext.Provider;

/** The form as last read, kept on the page while it is read again or could not be (its fields
 * and choices shown meanwhile, each picker saying the reading, nothing changed then), and where
 * the options stand. */
export function useShownForm(read: FormRead, retry: () => void): { readonly form: SetupForm | null; readonly source: PickSource } {
  const [last, setLast] = useState<SetupForm | null>(read.state === "read" ? read.form : null);
  if (read.state === "read" && read.form !== last) setLast(read.form);
  const form = read.state === "read" ? read.form : last;
  const source: PickSource = read.state === "read" ? READ : read.state === "reading" ? { state: "reading" } : { state: "failed", retry };
  return { form, source };
}

/** What a field is called on a page: its module's name for it in `language` (`shown`), else
 * `fallback` (what it is: its role). */
export function named(shown: Shown | null | undefined, language: Language, fallback: string): string {
  return (shown && localized(shown.title, language)) ?? fallback;
}

/** The part whose section holds `path`, among the form's parts. */
function partOf(parts: readonly FormPart[], path: readonly string[]): FormPart | null {
  return (
    parts.find((part) => {
      const section = part.location.split(".").slice(0, -1);
      return section.length > 0 && section.every((key, index) => path[index] === key);
    }) ?? null
  );
}

/** A form's models by the part each is of, as a page groups them: the part's name (`named`; the
 * section's key where no part holds it) and its models, in the form's order. */
export function modelGroups(form: Pick<SetupForm, "models" | "parts">, language: Language): readonly { readonly key: string; readonly title: string; readonly models: readonly SetupForm["models"][number][] }[] {
  const grouped = new Map<string, { readonly key: string; readonly title: string; readonly models: SetupForm["models"][number][] }>();
  for (const one of form.models) {
    const part = partOf(form.parts, one.path);
    const key = part?.location ?? one.path[0]!;
    if (!grouped.has(key)) grouped.set(key, { key, title: part === null ? one.path[0]! : named(part.shown, language, part.title), models: [] });
    grouped.get(key)!.models.push(one);
  }
  return [...grouped.values()];
}

/** `options` as the picker lists them, the form's state said in their place while it is read
 * again or could not be. */
function listOf(source: PickSource, options: readonly PickOption[]): PickList {
  if (source.state === "reading") return { state: "loading" };
  if (source.state === "failed") return { state: "failed", retry: source.retry };
  return { state: "ready", options };
}

/** A field by its schema, its value as the draft shows it (`value`), set (`onSet`), back to the
 * form's (`onRevert`) or to its default (`onUnset`): a switch as a switch; options, and any
 * other value typed where it takes one, in the shared picker; a text, typed in its edit panel
 * and written only when used. */
export function FieldEditor({ node, value, changed, onSet, onUnset, onRevert, source: given }: { readonly node: FieldNode; readonly value: unknown; readonly changed: boolean; readonly onSet: (value: unknown) => void; readonly onUnset: () => void; readonly onRevert: () => void; readonly source?: PickSource }) {
  const shared = useContext(SourceContext);
  const source = given ?? shared;
  const t = useText().editing;
  const hidden = masked(value);
  const editor = (() => {
    if (node.type === "boolean" && !hidden) return <Toggle label={node.title} value={value === true || (value === undefined && node.default === true)} note={node.description ?? undefined} onChange={onSet} disabled={source.state !== "read"} />;
    const current = value === undefined ? node.default : value;
    const typed: PickEditor = {
      key: "typed",
      row: node.custom ? t.customInput : undefined,
      title: node.custom ? t.customInput : node.title,
      fields: [{ key: "value", label: node.title, initial: hidden || current === undefined || current === null ? "" : String(current), note: hidden ? t.hidden : undefined, required: !node.nullable, problem: (text) => fieldProblem(node, text, t) }],
      onUse: (values, close) => (onSet(parsed(node, values.value ?? "")), close()),
    };
    if ((node.type === "choice" || node.options.length > 0) && !hidden) {
      const outside = current !== null && current !== undefined && !node.options.includes(current as string | number | boolean);
      const options = [...node.options.map((option) => ({ id: String(option), label: String(option) })), ...(node.nullable ? [{ id: UNSET, label: t.unset }] : [])];
      const level: PickLevel = {
        key: node.path.join("."),
        title: node.title,
        list: listOf(source, options),
        chosen: current === null ? UNSET : current === undefined ? null : String(current),
        ...(outside && !node.custom ? { kept: String(current) } : {}),
        empty: t.noOptions,
        onPick: (id, close) => (onSet(id === UNSET ? null : node.options.find((option) => String(option) === id)), close()),
        ...(node.custom ? { editors: [typed] } : {}),
      };
      return (
        <RowGroup>
          <PickerField label={node.title} value={current === null ? t.unset : shown(current, t)} levels={[level]} testID={`pick:${node.path.join(".")}`} />
        </RowGroup>
      );
    }
    return (
      <RowGroup>
        <PickerField label={node.title} value={shown(value, t, node.default)} editor={typed} disabled={source.state !== "read"} testID={`type:${node.path.join(".")}`} />
      </RowGroup>
    );
  })();
  return (
    <View style={styles.field} testID={`field:${node.path.join(".")}`}>
      {editor}
      {node.type !== "boolean" && node.description !== null ? <Text style={styles.note}>{node.description}</Text> : null}
      {changed ? (
        <ButtonRow>
          <Button label={t.revertField} onPress={onRevert} />
        </ButtonRow>
      ) : value !== undefined && node.default !== undefined && !hidden ? (
        <ButtonRow>
          <Button label={t.removeKey} onPress={onUnset} />
        </ButtonRow>
      ) : null}
    </View>
  );
}

/** Which of a task's fields a picker is: provider and model together, or one of them where a page
 * shows them as two (the model's then depending on the provider's). */
export type TaskPart = "both" | "provider" | "model";

/**
 * A task's provider and model, and a server of one's own where a provider's API can stand in,
 * written where the task's module declares it (`server_path`, its key's variable `key_path`),
 * for this field alone (its own path, never another field's choice). A provider only opens its
 * models (nothing written); a model chosen writes it with the provider it was opened from (and,
 * over a server of one's own, goes back to that provider's service), the key's variable following
 * where its key is sent (`serviceKey`: `readOf`, what the form read); a model of one's own is
 * typed and used in its edit panel; a server of one's own is chosen from the providers, its
 * address, model and key's variable typed and used together. As one of two fields (`part`), the
 * model's lists the models of the provider chosen, or says that one is to be chosen first.
 */
export function TaskModelEditor({ model, label, valueOf, readOf, onSet, part = "both", source: given }: { readonly model: TaskModel; readonly label?: string; readonly valueOf: (path: Path) => unknown; readonly readOf: (path: Path) => unknown; readonly onSet: (path: Path, value: unknown) => void; readonly part?: TaskPart; readonly source?: PickSource }) {
  const shared = useContext(SourceContext);
  const source = given ?? shared;
  const t = useText().editing;
  const providerPath = [...model.path, "provider"];
  const modelPath = [...model.path, "model"];
  const provider = String(valueOf(providerPath) ?? model.provider);
  const chosen = String(valueOf(modelPath) ?? model.model);
  const rawServer = valueOf(model.server_path);
  const server = rawServer === undefined ? model.server : typeof rawServer === "string" && !masked(rawServer) ? rawServer : rawServer === null ? null : model.server;
  const keyValue = valueOf(model.key_path);
  const served = model.providers.find((one) => one.name === provider);
  const titleOf = (name: string) => model.providers.find((one) => one.name === name)?.title ?? name;
  // What the picker shows: its first list (the providers, or the model's own list as one of two
  // fields), or the models of a provider opened from it.
  const [browsing, setBrowsing] = useState<{ readonly providers: true } | { readonly models: string } | null>(null);

  // A provider's model: that provider's service, the key's variable following where its key is
  // now sent (as the form read it for that same service, else the provider's own).
  const choose = (opened: string, name: string) => {
    if (opened !== provider) onSet(providerPath, opened);
    onSet(modelPath, name);
    if (server !== null) onSet(model.server_path, null);
    if (server !== null || opened !== provider) onSet(model.key_path, serviceKey({ provider: model.provider, server: model.server, key: readOf(model.key_path) }, opened));
  };
  // A server of one's own, as each provider able to stand in for one offers it.
  const servers = model.providers.filter((one) => one.server);
  const ownServer = (one: (typeof servers)[number]): PickEditor => ({
    key: `server:${one.name}`,
    row: servers.length > 1 ? t.ownServerOf(one.title) : t.ownServer,
    title: t.ownServer,
    fields: [
      { key: "address", label: t.serverAddress, initial: one.name === provider && server !== null ? server : "", required: true, problem: (text) => serverProblem(text, false, t) },
      { key: "model", label: t.modelName, initial: one.name === provider && server !== null ? chosen : "", required: true, problem: () => null },
      // The variable of this server's key, never the one a provider's service reads.
      { key: "variable", label: t.keyVariable, initial: one.name === provider && server !== null && typeof keyValue === "string" && !masked(keyValue) ? keyValue : "", note: t.keyVariableLine, required: true, problem: (text) => variableProblem(text, t) },
    ],
    onUse: (values, close) => {
      if (one.name !== provider) onSet(providerPath, one.name);
      onSet(model.server_path, values.address);
      onSet(modelPath, values.model);
      onSet(model.key_path, values.variable);
      close();
    },
  });
  // Where the task is written, for one who needs it: its details.
  const details = [model.path.join(".")];
  const providers: PickLevel = {
    key: "providers",
    title: t.provider,
    prompt: t.chooseProvider,
    details,
    list: listOf(source, model.providers.map((one) => ({ id: one.name, label: one.title }))),
    chosen: server !== null ? null : provider,
    ...(served === undefined && server === null ? { kept: provider } : {}),
    empty: t.noProviders,
    onPick: (name) => setBrowsing({ models: name }),
    editors: servers.map(ownServer),
  };
  const models = (opened: string): PickLevel => {
    const offered = model.providers.find((one) => one.name === opened);
    const names = offered?.models ?? [];
    const own = opened === provider && server === null;
    return {
      key: `models:${opened}`,
      title: titleOf(opened),
      prompt: t.chooseModel,
      details,
      list: listOf(source, names.map((name) => ({ id: name, label: name }))),
      chosen: own ? chosen : null,
      ...(own && !names.includes(chosen) ? { kept: chosen } : {}),
      empty: t.noModels,
      emptyAction: { label: t.chooseProviderAction, onPress: () => setBrowsing({ providers: true }) },
      // Its provider not one offered here: the provider is chosen first.
      ...(offered === undefined ? { upstream: { message: t.chooseProviderFirst, label: t.chooseProviderAction, onPress: () => setBrowsing({ providers: true }) } } : {}),
      onPick: (name, close) => (choose(opened, name), close()),
      editors: [{ key: "custom", row: t.customInput, title: t.customInput, fields: [{ key: "value", label: t.modelName, initial: "", note: t.anotherModelLine, required: true, problem: () => null }], onUse: (values, close) => (choose(opened, values.value ?? ""), close()) }],
    };
  };
  const first = part === "model" ? models(provider) : providers;
  const levels = browsing === null ? [first] : "models" in browsing ? (part === "model" ? [first, providers, models(browsing.models)] : [providers, models(browsing.models)]) : [first, providers];
  const back = () => setBrowsing(browsing !== null && "models" in browsing && part === "model" ? { providers: true } : null);
  const ownValue = server !== null ? t.ownServerValue(server) : null;
  const value = part === "provider" ? (ownValue ?? titleOf(provider)) : part === "model" ? chosen : `${ownValue ?? titleOf(provider)} · ${chosen}`;
  const name = part === "provider" ? t.provider : part === "model" ? t.model : (label ?? t.model);
  return <PickerField label={name} value={value} levels={levels} onBack={back} onClosed={() => setBrowsing(null)} testID={`pick:${model.path.join(".")}${part === "both" ? "" : `:${part}`}`} />;
}

/** A value Setup asks: its options (the default said), none where `optional`, any other typed
 * in its edit panel where `custom`; its description the list's prompt. */
export function AskedEditor({ setting, label, value, onSet, source: given }: { readonly setting: AskedSetting; readonly label?: string; readonly value: unknown; readonly onSet: (value: unknown) => void; readonly source?: PickSource }) {
  const shared = useContext(SourceContext);
  const source = given ?? shared;
  const t = useText().editing;
  const current = value === undefined ? setting.value : value;
  const outside = typeof current === "string" && !setting.options.includes(current);
  const name = label ?? setting.path.join(".");
  const level: PickLevel = {
    key: setting.path.join("."),
    title: name,
    ...(setting.description !== null ? { prompt: setting.description } : {}),
    details: [setting.path.join(".")],
    list: listOf(source, [...setting.options.map((option) => ({ id: option, label: option === setting.default ? `${option} · ${t.current}` : option })), ...(setting.optional ? [{ id: UNSET, label: t.unset }] : [])]),
    chosen: current === null ? UNSET : typeof current === "string" ? current : null,
    ...(outside && !setting.custom ? { kept: current } : {}),
    empty: t.noOptions,
    onPick: (id, close) => (onSet(id === UNSET ? null : id), close()),
    ...(setting.custom ? { editors: [{ key: "custom", row: t.customInput, title: t.customInput, fields: [{ key: "value", label: name, initial: outside ? current : "", required: true, problem: () => null }], onUse: (values: Readonly<Record<string, string>>, close: () => void) => (onSet(values.value), close()) }] } : {}),
  };
  return <PickerField label={name} value={current === null || current === undefined ? t.unset : String(current)} levels={[level]} testID={`pick:${setting.path.join(".")}`} />;
}

/** A server of one's own for `setting.of`, in place of its provider's (null): the provider's
 * service, or a server of one's own, its address and the variable holding its key (named by the
 * person, never derived) typed and used together; either written only as chosen. Back to the
 * provider's service, the key's variable follows (`serviceKey`, over `readKey` as the form read it). */
export function ServerEditor({ setting, label, value, keyValue, readKey, onSet, source: given }: { readonly setting: ServerSetting; readonly label?: string; readonly value: unknown; readonly keyValue: unknown; readonly readKey: unknown; readonly onSet: (path: Path, value: unknown) => void; readonly source?: PickSource }) {
  const shared = useContext(SourceContext);
  const source = given ?? shared;
  const t = useText().editing;
  const current = value === undefined ? setting.value : value;
  const own = typeof current === "string" && !masked(current) ? current : null;
  const name = label ?? t.useOwnServer;
  const level: PickLevel = {
    key: setting.path.join("."),
    title: name,
    details: [setting.path.join("."), setting.key_path.join(".")],
    list: listOf(source, [{ id: UNSET, label: t.providerService }]),
    chosen: current === null || current === undefined ? UNSET : null,
    empty: t.noOptions,
    // The provider's service: from a server of one's own, the key's variable follows (as the form
    // read it for that service, else the provider's own).
    onPick: (_, close) => {
      if (current !== null && current !== undefined) {
        onSet(setting.path, null);
        onSet(setting.key_path, serviceKey({ provider: setting.of, server: setting.value, key: readKey }, setting.of));
      }
      close();
    },
    editors: [
      {
        key: "server",
        row: t.ownServer,
        title: t.ownServer,
        fields: [
          { key: "address", label: t.serverAddress, initial: own ?? "", required: true, problem: (text) => serverProblem(text, setting.remote_https, t) },
          { key: "variable", label: t.keyVariable, initial: own !== null && typeof keyValue === "string" && !masked(keyValue) ? keyValue : "", note: t.keyVariableLine, required: true, problem: (text) => variableProblem(text, t) },
        ],
        onUse: (values, close) => {
          onSet(setting.path, values.address);
          onSet(setting.key_path, values.variable);
          close();
        },
      },
    ],
  };
  return <PickerField label={name} value={own !== null ? t.ownServerValue(own) : t.providerService} levels={[level]} testID={`pick:${setting.path.join(".")}`} />;
}

/**
 * A part's implementation, in the shared picker: named as its module names it (`named`), its
 * short purpose the list's prompt; each implementation offered (one not installed said so, the
 * save then installing it), Off where the part may be off; a value written that none offered is
 * kept to compare, chosen again only as asked. Its setting's path and what installs each are its
 * details. `note`: what to know of it on its row (not installed, edited).
 */
export function PartEditor({ part, value, note, onSet, source: given }: { readonly part: FormPart; readonly value: unknown; readonly note?: string; readonly onSet: (value: string | null) => void; readonly source?: PickSource }) {
  const shared = useContext(SourceContext);
  const source = given ?? shared;
  const t = useText().editing;
  const { language } = useLanguage();
  const name = named(part.shown, language, part.title);
  const purpose = localized(part.shown.purpose, language);
  const current = value === undefined ? part.value : value;
  const outside = typeof current === "string" && !part.offered.some((one) => one.name === current);
  const options = part.offered.map((one) => ({ id: one.name, label: one.name, ...(one.installed ? {} : { detail: t.notInstalled }) }));
  const level: PickLevel = {
    key: part.location,
    title: name,
    ...(purpose !== null ? { prompt: purpose } : {}),
    details: [part.location, ...part.offered.flatMap((one) => (one.package === null ? [] : [`${one.name} · ${t.installs(one.package)}`]))],
    list: listOf(source, [...options, ...(part.optional ? [{ id: UNSET, label: t.off }] : [])]),
    chosen: current === null ? UNSET : typeof current === "string" && !outside ? current : null,
    ...(outside ? { kept: current } : {}),
    empty: t.noOptions,
    onPick: (id, close) => (onSet(id === UNSET ? null : id), close()),
  };
  return <PickerField label={name} value={current === null || current === undefined ? t.off : String(current)} {...(note === undefined ? {} : { note })} levels={[level]} testID={`pick:${part.location}`} />;
}

/** A capability: on or off, with what it uses while on. */
export function SwitchEditor({ capability, value, onSet, source: given }: { readonly capability: SetupSwitch; readonly value: unknown; readonly onSet: (value: boolean) => void; readonly source?: PickSource }) {
  const shared = useContext(SourceContext);
  const source = given ?? shared;
  const t = useText().editing;
  const on = value === undefined ? capability.value : value === true;
  const uses = [
    capability.models.length > 0 ? t.usesModels(capability.models.map((one) => `${one.task}: ${one.provider} ${one.model}`).join(", ")) : null,
    capability.credentials.length > 0 ? t.usesKeys(capability.credentials.map((one) => one.name).join(", ")) : null,
    capability.local.length > 0 ? t.usesLocal(capability.local.join(", ")) : null,
  ].filter((line): line is string => line !== null);
  return (
    <View style={styles.field} testID={`switch:${capability.path.join(".")}`}>
      <Toggle label={capability.description ?? capability.path.join(".")} value={on} note={capability.path.join(".")} onChange={onSet} disabled={source.state !== "read"} />
      {uses.map((line) => (
        <Text key={line} style={styles.note}>
          {line}
        </Text>
      ))}
      {!on && uses.length > 0 ? <Text style={styles.note}>{t.capabilityOff}</Text> : null}
    </View>
  );
}

/** Each profile a section can read, as the Host offers them, in the shared picker: its full
 * path, where it fits and how, who else reads it; one refused said so with why, never chosen;
 * none (the bundle writing the section itself). Choosing changes the draft only: what it removes
 * is reviewed before it is saved. */
export function ProfilesEditor({ section, title, current, chosen, profiles, onChoose, disabled = false, source: given }: { readonly section: string; readonly title?: string; readonly current: string; readonly chosen: string | null | undefined; readonly profiles: readonly ProfileChoice[]; readonly onChoose: (name: string | null) => void; readonly disabled?: boolean; readonly source?: PickSource }) {
  const shared = useContext(SourceContext);
  const source = given ?? shared;
  const t = useText().editing;
  const offered = profiles.filter((one) => one.fits.some((fit) => fit.section === section));
  const refused = profiles.filter((one) => one.refused.some((found) => found.section === section) && !offered.includes(one));
  const selected = chosen === undefined ? current : chosen === null ? "bundles" : `profiles/${chosen}`;
  const BUNDLE = "\u0000bundle";
  const options: PickOption[] = [
    ...offered.map((profile) => {
      const fit = profile.fits.find((one) => one.section === section)!;
      const detail = [t.fits(`${section} · ${t.fitState[fit.state]}`), profile.bundles.length > 0 ? t.sharedBy(profile.bundles.join(", ")) : null, profile.link?.target ? t.linkTo(profile.link.target) : null].filter((part): part is string => part !== null).join(" · ");
      return { id: profile.name, label: profile.name === current ? `${profile.name} · ${t.current}` : profile.name, detail };
    }),
    ...refused.map((profile) => ({ id: profile.name, label: profile.name, unavailable: [t.profileRefused(section), ...profile.refused.filter((found) => found.section === section).flatMap((found) => found.problems.map((problem) => `${problem.location}: ${problem.problem}`))].join(" · ") })),
    { id: BUNDLE, label: t.writtenInBundle },
  ];
  const name = title ?? t.profileOf(section);
  const level: PickLevel = {
    key: section,
    title: name,
    list: listOf(source, options),
    chosen: selected.startsWith("bundles") ? BUNDLE : selected,
    empty: t.noOptions,
    onPick: (id, close) => (onChoose(id === BUNDLE ? null : id.replace(/^profiles\//, "")), close()),
  };
  const shownValue = selected.startsWith("bundles") ? t.writtenInBundle : selected.replace(/^profiles\//, "");
  return <PickerField label={name} value={shownValue} levels={[level]} disabled={disabled} testID={`pick:profile:${section}`} />;
}

const styles = StyleSheet.create({
  stack: { gap: space.sm },
  field: { gap: space.xs },
  note: { ...type.body, color: colors.textSecondary },
});
