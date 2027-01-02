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
 * written with it once one of that provider's models is chosen. What is typed is written once it
 * is confirmed (Return, the field left, or Use in the picker), never as it is typed.
 */
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { ButtonRow } from "../../../../../../components/content/blocks";
import { Button, Field, Toggle } from "../../../../../../components/controls/inputs";
import { PickerField, type PickLevel } from "../../../../../../components/controls/picker";
import { ChoiceGroup, ChoiceRow, InfoRow, RowGroup } from "../../../../../../components/controls/settings-rows";
import { useText, type Messages } from "../../../../../../i18n";
import type { AskedSetting, ProfileChoice, ServerSetting, SetupSwitch, TaskModel } from "../../../../../../protocol";
import type { FieldNode, Path } from "../../../../../../services/hosts/host/setup/edit/form-model";
import { masked } from "../../../../../../services/react";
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

/** A text typed, set once it is one the setting takes; its problem said beside it. */
/** No value: a choice's "Not set", apart from any option's own ID. */
const UNSET = "\u0000unset";

/** A text typed, written once confirmed (Return, or the field left) and only as its check allows. */
function TypedField({ label, initial, note, problem, onCommit, secure = false }: { readonly label: string; readonly initial: string; readonly note?: string; readonly problem: (text: string) => string | null; readonly onCommit: (text: string) => void; readonly secure?: boolean }) {
  const [text, setText] = useState(initial);
  const [kept, setKept] = useState(initial);
  const wrong = problem(text);
  const done = () => {
    if (wrong !== null || text === kept) return;
    setKept(text);
    onCommit(text);
  };
  return <Field label={label} value={text} note={note} secure={secure} problem={wrong} onChange={setText} onDone={done} />;
}

/** A field by its schema, its value as the draft shows it (`value`), set (`onSet`), back to the
 * form's (`onRevert`) or to its default (`onUnset`). */
export function FieldEditor({ node, value, changed, onSet, onUnset, onRevert }: { readonly node: FieldNode; readonly value: unknown; readonly changed: boolean; readonly onSet: (value: unknown) => void; readonly onUnset: () => void; readonly onRevert: () => void }) {
  const t = useText().editing;
  const hidden = masked(value);
  const editor = (() => {
    if (node.type === "boolean" && !hidden) return <Toggle label={node.title} value={value === true || (value === undefined && node.default === true)} note={node.description ?? undefined} onChange={onSet} />;
    if ((node.type === "choice" || node.options.length > 0) && !hidden) {
      const current = value === undefined ? node.default : value;
      const outside = current !== null && current !== undefined && !node.options.includes(current as string | number | boolean);
      const options = [...node.options.map((option) => ({ id: String(option), label: String(option) })), ...(node.nullable ? [{ id: UNSET, label: t.unset }] : [])];
      const level: PickLevel = {
        key: node.path.join("."),
        title: node.title,
        list: { state: "ready", options },
        chosen: current === null ? UNSET : current === undefined ? null : String(current),
        ...(outside ? { kept: String(current) } : {}),
        empty: t.noOptions,
        onPick: (id, close) => {
          onSet(id === UNSET ? null : node.options.find((option) => String(option) === id));
          close();
        },
        ...(node.custom ? { custom: { label: t.custom, note: t.customLine, initial: outside ? String(current) : "", problem: (text: string) => fieldProblem(node, text, t), onUse: (text: string, close: () => void) => (onSet(text), close()) } } : {}),
      };
      return <PickerField label={node.title} value={current === null ? t.unset : shown(current, t)} levels={[level]} testID={`pick:${node.path.join(".")}`} />;
    }
    const initial = hidden || value === undefined || value === null ? "" : String(value);
    return <TypedField label={node.title} initial={initial} note={hidden ? t.hidden : (node.description ?? undefined)} problem={(text) => fieldProblem(node, text, t)} onCommit={(text) => onSet(parsed(node, text))} />;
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

/** A task's provider and model, and a server of one's own where its provider's API can stand in,
 * written where the task's module declares it (`server_path`, its key's variable `key_path`):
 * provider, model and server as the draft shows them (`valueOf`), for this field alone (its own
 * path, never another field's choice). A provider chosen only opens its models (`browsing`): the
 * field is written once one of them is chosen, provider and model together; left before that,
 * nothing changes (the handoff's §12.2). */
export function TaskModelEditor({ model, label, valueOf, onSet, withServer = true }: { readonly model: TaskModel; readonly label?: string; readonly valueOf: (path: Path) => unknown; readonly onSet: (path: Path, value: unknown) => void; readonly withServer?: boolean }) {
  const t = useText().editing;
  const providerPath = [...model.path, "provider"];
  const modelPath = [...model.path, "model"];
  const provider = String(valueOf(providerPath) ?? model.provider);
  const chosen = String(valueOf(modelPath) ?? model.model);
  // The provider whose models are listed in the picker, once one is opened (null: its providers).
  const [browsing, setBrowsing] = useState<string | null>(null);
  const served = model.providers.find((one) => one.name === provider);
  // A model chosen: with the provider it was opened from, where that is another than the field's.
  const choose = (opened: string, name: string) => {
    if (opened !== provider) onSet(providerPath, opened);
    onSet(modelPath, name);
  };
  const titleOf = (name: string) => model.providers.find((one) => one.name === name)?.title ?? name;
  const providers: PickLevel = {
    key: "providers",
    title: t.provider,
    list: { state: "ready", options: model.providers.map((one) => ({ id: one.name, label: one.title })) },
    chosen: provider,
    ...(served === undefined ? { kept: provider } : {}),
    empty: t.noOptions,
    onPick: (name) => setBrowsing(name),
  };
  const models = (opened: string): PickLevel => {
    const offered = model.providers.find((one) => one.name === opened)?.models ?? [];
    const own = opened === provider;
    return {
      key: `models:${opened}`,
      title: t.modelsOf(titleOf(opened)),
      list: { state: "ready", options: offered.map((name) => ({ id: name, label: name })) },
      chosen: own ? chosen : null,
      ...(own && !offered.includes(chosen) ? { kept: chosen } : {}),
      empty: t.noModels(titleOf(opened)),
      onPick: (name, close) => (choose(opened, name), close()),
      custom: { label: t.anotherModel, note: t.anotherModelLine, initial: "", problem: () => null, onUse: (name, close) => (choose(opened, name), close()) },
    };
  };
  const serverPath = model.server_path;
  const keyPath = model.key_path;
  const server = valueOf(serverPath);
  const own = typeof server === "string" && !masked(server) ? server : model.server;
  const [ownServer, setOwnServer] = useState(own !== null);
  return (
    <View style={styles.stack}>
      <PickerField
        label={label ?? t.model}
        value={`${titleOf(provider)} · ${chosen}`}
        levels={browsing === null ? [providers] : [providers, models(browsing)]}
        onBack={() => setBrowsing(null)}
        onClosed={() => setBrowsing(null)}
        testID={`pick:${model.path.join(".")}`}
      />
      {withServer && served?.server === true ? (
        <View style={styles.stack}>
          <Toggle label={t.ownServer} value={ownServer} note={t.serverLine} onChange={setOwnServer} />
          {ownServer ? (
            <>
              <TypedField label={t.serverAddress} initial={own ?? ""} problem={(text) => serverProblem(text, false, t)} onCommit={(text) => onSet(serverPath, text)} />
              <TypedField label={t.keyVariable} initial={typeof valueOf(keyPath) === "string" && !masked(valueOf(keyPath)) ? String(valueOf(keyPath)) : ""} note={t.keyVariableLine} problem={(text) => variableProblem(text, t)} onCommit={(text) => onSet(keyPath, text)} />
            </>
          ) : own !== null ? (
            <ButtonRow>
              <Button label={t.providerService} onPress={() => onSet(serverPath, null)} />
            </ButtonRow>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** A value Setup asks (its options, any other where `custom`, none where `optional`). */
export function AskedEditor({ setting, label, value, onSet }: { readonly setting: AskedSetting; readonly label?: string; readonly value: unknown; readonly onSet: (value: unknown) => void }) {
  const t = useText().editing;
  const current = value === undefined ? setting.value : value;
  const outside = typeof current === "string" && !setting.options.includes(current);
  const level: PickLevel = {
    key: setting.path.join("."),
    title: label ?? setting.path.join("."),
    list: { state: "ready", options: [...setting.options.map((option) => ({ id: option, label: option === setting.default ? `${option} · ${t.current}` : option })), ...(setting.optional ? [{ id: UNSET, label: t.unset }] : [])] },
    chosen: current === null ? UNSET : typeof current === "string" ? current : null,
    ...(outside ? { kept: current } : {}),
    empty: t.noOptions,
    onPick: (id, close) => (onSet(id === UNSET ? null : id), close()),
    ...(setting.custom ? { custom: { label: t.custom, note: t.customLine, initial: outside ? current : "", problem: () => null, onUse: (text: string, close: () => void) => (onSet(text), close()) } } : {}),
  };
  return (
    <View style={styles.stack}>
      {setting.description !== null ? <Text style={styles.note}>{setting.description}</Text> : null}
      <PickerField label={label ?? setting.path.join(".")} value={current === null || current === undefined ? t.unset : String(current)} levels={[level]} testID={`pick:${setting.path.join(".")}`} />
    </View>
  );
}

/** A server of one's own for `setting.of`, in place of its provider's (null), with the variable
 * holding its key where its mark declares it (`key_path`): never derived here, the person names
 * it. */
export function ServerEditor({ setting, value, keyValue, onSet }: { readonly setting: ServerSetting; readonly value: unknown; readonly keyValue: unknown; readonly onSet: (path: Path, value: unknown) => void }) {
  const t = useText().editing;
  const current = value === undefined ? setting.value : value;
  const [own, setOwn] = useState(typeof current === "string");
  const keyPath = setting.key_path;
  return (
    <View style={styles.stack}>
      <Toggle label={t.ownServer} value={own} note={t.serverLine} onChange={(next) => (setOwn(next), next ? undefined : onSet(setting.path, null))} />
      {own ? (
        <>
          <TypedField label={t.serverAddress} initial={typeof current === "string" ? current : ""} problem={(text) => serverProblem(text, setting.remote_https, t)} onCommit={(text) => onSet(setting.path, text)} />
          <TypedField label={t.keyVariable} initial={typeof keyValue === "string" && !masked(keyValue) ? keyValue : ""} note={t.keyVariableLine} problem={(text) => variableProblem(text, t)} onCommit={(text) => onSet(keyPath, text)} />
        </>
      ) : null}
    </View>
  );
}

/** A capability: on or off, with what it uses while on. */
export function SwitchEditor({ capability, value, onSet }: { readonly capability: SetupSwitch; readonly value: unknown; readonly onSet: (value: boolean) => void }) {
  const t = useText().editing;
  const on = value === undefined ? capability.value : value === true;
  const uses = [
    capability.models.length > 0 ? t.usesModels(capability.models.map((one) => `${one.task}: ${one.provider} ${one.model}`).join(", ")) : null,
    capability.credentials.length > 0 ? t.usesKeys(capability.credentials.map((one) => one.name).join(", ")) : null,
    capability.local.length > 0 ? t.usesLocal(capability.local.join(", ")) : null,
  ].filter((line): line is string => line !== null);
  return (
    <View style={styles.field} testID={`switch:${capability.path.join(".")}`}>
      <Toggle label={capability.description ?? capability.path.join(".")} value={on} note={capability.path.join(".")} onChange={onSet} />
      {uses.map((line) => (
        <Text key={line} style={styles.note}>
          {line}
        </Text>
      ))}
      {!on && uses.length > 0 ? <Text style={styles.note}>{t.capabilityOff}</Text> : null}
    </View>
  );
}

/** Each profile a section can read, as the Host offers them: its full path, where it fits and
 * how, who else reads it; none (the bundle writing the section itself). */
export function ProfilesEditor({ section, current, chosen, profiles, onChoose }: { readonly section: string; readonly current: string; readonly chosen: string | null | undefined; readonly profiles: readonly ProfileChoice[]; readonly onChoose: (name: string | null) => void }) {
  const t = useText().editing;
  const offered = profiles.filter((one) => one.fits.some((fit) => fit.section === section));
  const refused = profiles.filter((one) => one.refused.some((found) => found.section === section));
  const selected = chosen === undefined ? current : chosen === null ? "bundles" : `profiles/${chosen}`;
  return (
    <View style={styles.stack}>
      <ChoiceGroup label={t.profileOf(section)}>
        {offered.map((profile) => {
          const fit = profile.fits.find((one) => one.section === section)!;
          const detail = [t.fits(`${section} · ${t.fitState[fit.state]}`), profile.bundles.length > 0 ? t.sharedBy(profile.bundles.join(", ")) : null, profile.link?.target ? t.linkTo(profile.link.target) : null].filter((part): part is string => part !== null).join(" · ");
          return <ChoiceRow key={profile.name} label={profile.name === current ? `${profile.name} · ${t.current}` : profile.name} detail={detail} chosen={selected === profile.name} onPress={() => onChoose(profile.name.replace(/^profiles\//, ""))} />;
        })}
        <ChoiceRow label={t.writtenInBundle} chosen={selected.startsWith("bundles")} onPress={() => onChoose(null)} />
      </ChoiceGroup>
      {refused.length > 0 ? (
        <RowGroup>
          {refused.map((profile) => (
            <InfoRow
              key={profile.name}
              label={profile.name}
              value={t.profileRefused(section)}
              lines={profile.refused.filter((found) => found.section === section).flatMap((found) => found.problems.map((problem) => `${problem.location}: ${problem.problem}`))}
            />
          ))}
        </RowGroup>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.sm },
  field: { gap: space.xs },
  note: { ...type.body, color: colors.textSecondary },
});
