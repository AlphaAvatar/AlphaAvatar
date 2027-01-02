/**
 * Editing a saved bundle (Setup · Edit and its states): its form as the Host reads it, every
 * setting as its module declares it; the person's draft, kept on this device; checked, then
 * saved, or what it needs installed, as the Host answers. One page, its views its own: the
 * overview, each part's editor, the conflicts to decide, the check and what saving would affect,
 * the packages to install, and what was asked. Nothing is sent before the person asks; leaving
 * cancels nothing and keeps the draft.
 */
import { useState, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { ButtonRow, FactCard, Notice, PageHeading, Stack } from "../../../../../../components/content/blocks";
import { Button, Toggle, type ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { localized, useLanguage, useText, type Messages } from "../../../../../../i18n";
import type { OperationView, SaveReview, SetupForm } from "../../../../../../protocol";
import type { Draft } from "../../../../../../services/hosts/host/setup/edit/draft";
import type { FormNode, Path } from "../../../../../../services/hosts/host/setup/edit/form-model";
import { changeAt, changedIn, empty, endedAs, fieldAtLocation, formValue, groupOf, keyOf, locationOf, replacing, sectionNodes, shownValue, switching, undecided, useReconnect, writtenAt } from "../../../../../../services/react";
import type { SetupEditorState } from "../../../../../../services/hosts/host/setup/edit/setup-editor";
import { colors, space, type } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import { trackedActivity, type HostPageProps } from "../../page";
import { stoppedPage } from "../../stopped";
import { AskedEditor, FieldEditor, ProfilesEditor, ServerEditor, SwitchEditor, TaskModelEditor, shown } from "./fields";

type Words = Messages["editing"];

/** A view of the page's own. */
type EditorView =
  | { readonly kind: "overview" }
  | { readonly kind: "model"; readonly key: string }
  | { readonly kind: "part"; readonly location: string }
  | { readonly kind: "profiles"; readonly section: string }
  | { readonly kind: "section"; readonly section: string }
  /** A service's address, on a page of its own (ServerAddress): the field typing it alone. */
  | { readonly kind: "server"; readonly location: string }
  | { readonly kind: "conflicts" }
  | { readonly kind: "review" }
  | { readonly kind: "plan" }
  /** An installation refused as the Host stopped, the choices restored (MReview): the latest plan
   * read and reviewed before anything is installed. */
  | { readonly kind: "reviewInstall" }
  | { readonly kind: "leave" };

export interface BundleEditorProps extends HostPageProps {
  readonly bundle: string;
  readonly editor: SetupEditorState;
  /** A setting to show first (a repair's location), by its location. */
  readonly focus: string | null;
  /** The focus a service's address: edited on a page of its own, back to it from the review. */
  readonly server?: boolean;
  readonly onSet: (path: Path, value: unknown) => void;
  readonly onUnset: (path: Path) => void;
  readonly onRevert: (path: Path) => void;
  /** Undo what this page changed of the one setting it edits alone (a service's address): put
   * back as the draft held it when the page opened. */
  readonly onRestore: () => void;
  readonly onChoose: (section: string, name: string | null) => void;
  readonly onDecide: (path: Path, keep: "mine" | "theirs") => void;
  readonly onDecideProfile: (section: string, keep: "mine" | "theirs") => void;
  readonly onDiscard: () => void;
  readonly onRead: () => void;
  readonly onCheck: () => void;
  /** Save the checked draft; `replacing`: the person confirmed what choosing a profile removes
   * from the bundle. */
  readonly onSave: (options: { readonly replacing: boolean }) => void;
  readonly onInstall: () => void;
  /** Read what installing for the draft (or, with no change, the saved settings) would do. */
  readonly onPlan: () => void;
  readonly onCancel: () => void;
  readonly onCheckAsked: () => void;
  readonly onDone: () => void;
  /** The Host's connection checked again (a request refused as it stopped or restarted). */
  readonly onReconnect: () => void;
  readonly onBack: () => void;
  readonly onOpenFile: (file: string, line: number | null) => void;
  /** Add, replace or remove what the selected parts read, on this Host (Setup · Credentials). */
  readonly onCredentials: () => void;
  readonly onAvatar: () => void;
  /** Opened from a Setup under way: a save goes on with it. */
  readonly inSetup?: boolean;
  /** Go on with the Setup once a save (from one) or an installation succeeded: its next step. */
  readonly onContinue?: (after: "save" | "install") => void;
}

// A revision as `sha256:<hex>`, by its digest's first and last four characters.
const short = (revision: string) => {
  const digest = revision.replace(/^sha256:/, "");
  return digest.length > 12 ? `${digest.slice(0, 4)}…${digest.slice(-4)}` : digest;
};

/** What a section is called: its schema's title, else its key. */
function sectionTitle(form: SetupForm, section: string): string {
  return form.sections.find((one) => one.section === section)?.title ?? section;
}

/** The packages the draft's check says are missing, each by what needs it: a selection no
 * installed package serves, and what a selection needs that this environment lacks. */
function missing(review: Pick<SaveReview, "unavailable" | "dependencies">): readonly { readonly what: string; readonly packages: readonly string[] }[] {
  return [
    ...review.unavailable.map((part) => ({ what: `${part.location}: ${part.implementation}`, packages: part.package === null ? [] : [part.package] })),
    ...review.dependencies.filter((need) => need.missing.length > 0).map((need) => ({ what: need.location, packages: need.missing })),
  ];
}

/** The draft's change at `path` shown with its value and where it is written. */
function ValueRow({ label, path, form, draft, t, onPress }: { readonly label: string; readonly path: Path; readonly form: SetupForm; readonly draft: Draft; readonly t: Words; readonly onPress: () => void }) {
  const value = shownValue(draft, form, path);
  const written = writtenAt(form, path);
  const changed = changeAt(draft, path) !== null;
  const detail = [changed ? t.edited : null, written === null ? t.notWritten : written.expression ? t.expression : t.written(written.line)].filter((part): part is string => part !== null).join(" · ");
  return <SettingRow label={label} detail={detail} value={shown(value, t)} onPress={onPress} />;
}

/** A section's settings, field by field, as their schemas type them. */
function NodeEditor({ node, form, draft, props, focus }: { readonly node: FormNode; readonly form: SetupForm; readonly draft: Draft; readonly props: BundleEditorProps; readonly focus: string | null }): ReactNode {
  const t = useText().editing;
  if (node.kind === "group") {
    return (
      <View style={styles.group} key={keyOf(node.path)}>
        <Text accessibilityRole="header" style={styles.groupTitle}>
          {node.title}
        </Text>
        {node.description !== null ? <Text style={styles.note}>{node.description}</Text> : null}
        {node.children.map((child) => (
          <NodeEditor key={keyOf(child.path)} node={child} form={form} draft={draft} props={props} focus={focus} />
        ))}
      </View>
    );
  }
  if (node.kind === "opaque") {
    const file = form.sections.find((one) => one.section === node.path[0])?.file ?? null;
    const written = writtenAt(form, node.path);
    return (
      <RowGroup>
        <SettingRow label={node.title} detail={[locationOf(node.path), t.advancedLead].join(" · ")} value={t.openFile} onPress={() => (file === null ? undefined : props.onOpenFile(file, written?.line ?? null))} />
      </RowGroup>
    );
  }
  const refused = form.refused.find((one) => one.location === locationOf(node.path));
  return (
    <View style={[styles.field, focus === locationOf(node.path) && styles.focused]}>
      {refused !== undefined ? <Notice>{`${refused.problem}${refused.line !== null ? ` · ${t.written(refused.line)}` : ""}`}</Notice> : null}
      <FieldEditor
        node={node}
        value={shownValue(draft, form, node.path)}
        changed={changeAt(draft, node.path) !== null}
        onSet={(value) => props.onSet(node.path, value)}
        onUnset={() => props.onUnset(node.path)}
        onRevert={() => props.onRevert(node.path)}
      />
    </View>
  );
}

/** The overview: every part of the form, each opening its editor. */
function Overview({ form, draft, props, setView }: { readonly form: SetupForm; readonly draft: Draft; readonly props: BundleEditorProps; readonly setView: (view: EditorView) => void }) {
  const t = useText().editing;
  const sections = sectionNodes(form);
  const nodes = sections.map((one) => one.node);
  const unmapped = form.refused.filter((one) => fieldAtLocation(nodes, one.location) === null);
  return (
    <View style={styles.stack}>
      {form.unavailable.length > 0 ? (
        // Selected, in a file saved or edited elsewhere, and not installed: installed without a change.
        <RowGroup>
          <SettingRow
            label={t.installMissing}
            detail={form.unavailable.map((one) => `${one.location}: ${one.implementation}`).join(" · ")}
            onPress={() => {
              setView({ kind: "plan" });
              props.onPlan();
            }}
          />
        </RowGroup>
      ) : null}
      {form.refused.length > 0 ? (
        <SettingsGroup title={t.refused}>
          <Text style={styles.note}>{t.refusedLead}</Text>
          <RowGroup>
            {form.refused.map((one) => {
              const mapped = !unmapped.includes(one);
              const file = one.file === null ? null : one.file.replace(/^configs\//, "").replace(/\.ya?ml$/, "");
              return (
                <SettingRow
                  key={one.location}
                  label={one.location}
                  detail={[one.problem, one.file, one.line === null ? null : t.written(one.line)].filter((part): part is string => part !== null).join(" · ")}
                  value={mapped ? t.showField : t.openFile}
                  onPress={() => (mapped ? setView({ kind: "section", section: one.location.split(".")[0]! }) : file === null ? undefined : props.onOpenFile(file, one.line))}
                />
              );
            })}
          </RowGroup>
        </SettingsGroup>
      ) : null}
      {form.models.length > 0 ? (
        <SettingsGroup title={t.models}>
          <RowGroup>
            {form.models.map((model) => {
              const label = model.path.includes("tasks") ? model.path[model.path.length - 1]! : model.path.join(".");
              if (model.kind === "llm" || model.kind === "embedding") {
                const value = `${String(shownValue(draft, form, [...model.path, "provider"]) ?? model.provider)} · ${String(shownValue(draft, form, [...model.path, "model"]) ?? model.model)}`;
                const changed = changeAt(draft, [...model.path, "provider"]) !== null || changeAt(draft, [...model.path, "model"]) !== null;
                return <SettingRow key={keyOf(model.path)} label={label} detail={changed ? t.edited : model.kind} value={value} onPress={() => setView({ kind: "model", key: keyOf(model.path) })} />;
              }
              return <ValueRow key={keyOf(model.path)} label={label} path={model.path} form={form} draft={draft} t={t} onPress={() => setView({ kind: "model", key: keyOf(model.path) })} />;
            })}
          </RowGroup>
        </SettingsGroup>
      ) : null}
      {form.switches.length > 0 ? (
        <SettingsGroup title={t.capabilities}>
          <View style={styles.stack}>
            {form.switches.map((capability) => (
              <SwitchEditor key={keyOf(capability.path)} capability={capability} value={shownValue(draft, form, capability.path)} onSet={(value) => props.onSet(capability.path, value)} />
            ))}
          </View>
        </SettingsGroup>
      ) : null}
      <SettingsGroup title={t.implementations}>
        <RowGroup>
          {form.parts.map((part) => {
            const path = part.location.split(".");
            const value = shownValue(draft, form, path);
            const unserved = form.unavailable.find((one) => one.location === part.location);
            return (
              <SettingRow
                key={part.location}
                label={part.title}
                detail={[part.location, unserved !== undefined ? `${t.notInstalled}${unserved.package !== null ? ` · ${t.installs(unserved.package)}` : ""}` : null, changeAt(draft, path) !== null ? t.edited : null].filter((one): one is string => one !== null).join(" · ")}
                value={value === null || value === undefined ? t.off : String(value)}
                onPress={() => setView({ kind: "part", location: part.location })}
              />
            );
          })}
        </RowGroup>
      </SettingsGroup>
      <SettingsGroup title={t.profiles}>
        <RowGroup>
          {form.sections
            .filter((section) => form.profiles.some((profile) => profile.fits.some((fit) => fit.section === section.section)))
            .map((section) => {
              const chosen = draft.profiles.find((one) => one.section === section.section);
              const value = chosen === undefined ? section.file : chosen.name === null ? t.writtenInBundle : `profiles/${chosen.name}`;
              return <SettingRow key={section.section} label={sectionTitle(form, section.section)} detail={chosen !== undefined ? t.edited : section.section} value={value} onPress={() => setView({ kind: "profiles", section: section.section })} />;
            })}
        </RowGroup>
      </SettingsGroup>
      <SettingsGroup title={t.advanced}>
        <Text style={styles.note}>{t.advancedLead}</Text>
        <RowGroup>
          {sections.map(({ section }) => (
            <SettingRow
              key={section.section}
              label={sectionTitle(form, section.section)}
              detail={section.file}
              value={draft.changes.filter((change) => change.path[0] === section.section).length > 0 ? t.edited : ""}
              onPress={() => setView({ kind: "section", section: section.section })}
            />
          ))}
        </RowGroup>
      </SettingsGroup>
      <SettingsGroup title={t.credentials}>
        <Text style={styles.note}>{t.credentialsLead}</Text>
        <RowGroup>
          {/* A variable once for each source and state its reads find, never merged by name. */}
          {form.needs.map((need) => (
            <InfoRow
              key={`${need.name}|${need.source ?? ""}|${need.state}|${need.purpose}`}
              label={need.name}
              value={`${t.credentialState[need.state]} · ${t.credentialSource[need.source ?? "none"]}`}
              lines={[need.purpose, need.required ? t.required : t.optionalKey]}
            />
          ))}
          <SettingRow label={t.manageKeys} onPress={props.onCredentials} />
        </RowGroup>
      </SettingsGroup>
      <SettingsGroup title={t.files}>
        <Text style={styles.note}>{t.filesLead}</Text>
        <RowGroup>
          {form.files.map((file) => (
            <SettingRow
              key={file.name}
              label={file.name}
              detail={[t.fileRevision(short(file.revision)), file.bundles.length > 0 ? t.readBy(file.bundles.join(", ")) : null, file.link?.target ? t.linkTo(file.link.target) : null].filter((one): one is string => one !== null).join(" · ")}
              value={t.openFile}
              onPress={() => props.onOpenFile(file.name, null)}
            />
          ))}
        </RowGroup>
      </SettingsGroup>
    </View>
  );
}

/** Why `section`'s settings are not edited now: the profile chosen for it is saved first, or, a
 * newer reading having left the choice to decide, decided and saved first. */
function SwitchNotice({ draft, section, t }: { readonly draft: Draft; readonly section: string; readonly t: Words }) {
  const chosen = switching(draft, section);
  if (chosen === null) return null;
  const target = chosen.name === null ? t.writtenInBundle : `profiles/${chosen.name}`;
  return <Notice>{undecided(draft, section) !== null ? t.switchUndecided(target) : t.switchPending(target)}</Notice>;
}

/** What choosing a profile for `section` does once saved: where the bundle writes the section
 * itself, those settings, their lines and the comments among them are removed from it; choosing
 * none, the section is read from the bundle, its defaults where it writes none; a profile's own
 * file is never changed by it. Until it is saved and read again, the section is not edited. */
function SwitchImpact({ form, draft, section, t }: { readonly form: SetupForm; readonly draft: Draft; readonly section: string; readonly t: Words }) {
  const chosen = switching(draft, section);
  if (chosen === null) return null;
  const written = form.written.filter((key) => key.path[0] === section);
  const lines = written.map((key) => key.line);
  const keys = [...new Set(written.filter((key) => key.path.length === 2).map((key) => key.path[1]!))];
  const target = chosen.name === null ? t.writtenInBundle : `profiles/${chosen.name}`;
  return (
    <RowGroup>
      <InfoRow label={sectionTitle(form, section)} value={`${chosen.base} → ${target}`} lines={[t.switchPending(target)]} />
      {replacing(draft, chosen) ? (
        <InfoRow label={t.replacingRemoved(chosen.base)} value={lines.length > 0 ? t.replacingLines(Math.min(...lines), Math.max(...lines)) : t.replacingNothing} lines={[keys.join(", "), t.replacingComments]} />
      ) : chosen.name === null ? (
        <InfoRow label={t.switchToBundle} value={t.switchToBundleLine} />
      ) : null}
    </RowGroup>
  );
}

/** What saving a service's address changes (EFieldsCheck): the address as the form last read it
 * and as typed, the configurations its save reaches, and that the service's credentials, kept and
 * never shown, may be sent to the new address once it is saved. */
function AddressReview({ form, draft, path, checked, host, t }: { readonly form: SetupForm; readonly draft: Draft; readonly path: Path; readonly checked: SaveReview; readonly host: string; readonly t: Words }) {
  const change = changeAt(draft, path);
  if (change === null) return null;
  return (
    <SettingsGroup title={t.serverAddress}>
      <RowGroup>
        <InfoRow label={t.currentAddress} value={shown(formValue(form, path), t)} />
        <InfoRow label={t.newAddress} value={shown(change.remove ? undefined : change.value, t)} />
        <InfoRow label={t.usedBy} value={checked.reaches.join(", ")} lines={checked.unread_bundles.length > 0 ? [t.unread(checked.unread_bundles.join(", "))] : []} />
        <InfoRow label={t.credentials} value={t.credentialsKept(host)} />
      </RowGroup>
      <Text style={styles.note}>{t.addressImpact}</Text>
    </SettingsGroup>
  );
}

/** The check: under way, refused (each setting at fault located), what saving would do, or none:
 * the draft changed since it was checked, so checked again before anything is saved. */
function Review({ form, review, props, t, setView, reaches = true }: { readonly form: SetupForm; readonly review: SetupEditorState["review"]; readonly props: BundleEditorProps; readonly t: Words; readonly setView: (view: EditorView) => void; readonly reaches?: boolean }) {
  if (review.state === "checking") return <FactCard outlined fact={{ caption: props.bundle, title: t.checkingTitle, lines: [t.checkingLine] }} />;
  if (review.state === "none") return <FactCard outlined fact={{ caption: props.bundle, title: t.changedTitle, lines: [t.changedLine] }} />;
  if (review.state === "refused") {
    const details = (review.details ?? {}) as { readonly origins?: readonly { readonly location: string; readonly problem: string; readonly file: string | null; readonly line: number | null }[]; readonly path?: readonly string[]; readonly file?: string; readonly line?: number };
    const lines =
      review.code === "config_uneditable"
        ? [t.uneditable, review.message]
        : review.code === "credential_value"
          ? [t.credentialValue, review.message]
          : review.code === "revision_conflict"
            ? [t.conflictSaved]
            : [t.refusedText(review.code), review.message];
    return (
      <View style={styles.stack}>
        <FactCard outlined fact={{ caption: props.bundle, title: review.code, lines }} />
        {details.origins !== undefined ? (
          <RowGroup>
            {details.origins.map((origin) => {
              const mapped = fieldAtLocation(sectionNodes(form).map((one) => one.node), origin.location) !== null;
              const file = origin.file === null ? null : origin.file.replace(/^configs\//, "").replace(/\.ya?ml$/, "");
              return (
                <SettingRow
                  key={origin.location}
                  label={origin.location}
                  detail={[origin.problem, origin.file, origin.line === null ? null : t.written(origin.line)].filter((one): one is string => one !== null).join(" · ")}
                  value={mapped ? t.showField : t.openFile}
                  onPress={() => (mapped ? setView({ kind: "section", section: origin.location.split(".")[0]! }) : file === null ? undefined : props.onOpenFile(file, origin.line))}
                />
              );
            })}
          </RowGroup>
        ) : null}
      </View>
    );
  }
  const checked = review.review;
  const avatar = props.connection.avatar;
  const effect = avatar.freshness === "unknown" ? t.effectUnknown : avatar.value.state === "running" ? t.effectRunning : t.effectStopped;
  const absent = form.needs.filter((need) => need.required && need.state !== "set").map((need) => need.name);
  const lacking = missing(checked);
  return (
    <View style={styles.stack}>
      <SettingsGroup title={t.writes}>
        <RowGroup>
          {checked.files.length === 0 ? <InfoRow label={t.writes} value={t.writesNone} /> : null}
          {checked.files.map((file) => (
            <InfoRow key={file.name} label={file.name} value={`${short(file.base_revision)} → ${short(file.revision)}`} lines={[t.readBy(file.bundles.join(", "))]} />
          ))}
        </RowGroup>
      </SettingsGroup>
      {reaches ? (
        <SettingsGroup title={t.reaches}>
          <RowGroup>
            <InfoRow label={t.reaches} value={checked.reaches.join(", ")} lines={checked.unread_bundles.length > 0 ? [t.unread(checked.unread_bundles.join(", "))] : []} />
          </RowGroup>
        </SettingsGroup>
      ) : null}
      {lacking.length > 0 ? (
        <SettingsGroup title={t.planTitle}>
          <RowGroup>
            <SettingRow
              label={t.missingPackages}
              detail={lacking.map((one) => one.what).join(" · ")}
              value={lacking.flatMap((one) => one.packages).join(", ")}
              onPress={() => {
                setView({ kind: "plan" });
                props.onPlan();
              }}
            />
          </RowGroup>
        </SettingsGroup>
      ) : null}
      <SettingsGroup title={t.credentials}>
        <RowGroup>
          <InfoRow label={t.credentials} value={absent.length === 0 ? t.credentialsOk : t.credentialsMissing(absent.join(", "))} />
        </RowGroup>
      </SettingsGroup>
      <SettingsGroup title={t.effectTitle}>
        <RowGroup>
          <InfoRow label={t.effectTitle} value={effect} />
        </RowGroup>
      </SettingsGroup>
    </View>
  );
}

/** What was asked of the Host, as it answers: a save or an installation. */
function Asked({ state, props, t }: { readonly state: Exclude<SetupEditorState["asked"], { step: "idle" }>; readonly props: BundleEditorProps; readonly t: Words }) {
  const host = props.entry.name;
  if (state.step === "storage") return <FactCard outlined fact={{ caption: props.bundle, title: t.unclearTitle, lines: [t.storage] }} />;
  const install = state.change === "install";
  switch (state.step) {
    case "reading":
      return <FactCard outlined fact={{ caption: props.bundle, title: t.readTitle, lines: [t.readLine] }} />;
    case "sending":
      return <FactCard outlined fact={{ caption: props.bundle, title: install ? t.installingTitle : t.savingTitle, lines: [] }} />;
    case "accepted":
      return install ? <Installing operation={state.operation} stale={state.stale} t={t} /> : <FactCard outlined fact={{ caption: props.bundle, title: t.savingTitle, lines: [t.savingLine(host)] }} />;
    case "unknown":
      return <FactCard outlined fact={{ caption: props.bundle, title: t.unclearTitle, lines: [t.notKnown[state.why], state.final ? t.stopTrackingLine : t.unclearLine] }} />;
    case "refused":
      return <FactCard outlined fact={{ caption: props.bundle, title: t.failedTitle, lines: [state.code === "unsaved" ? t.unsaved : t.refusedAsked(state.code), t.failedDraft] }} />;
    case "ended": {
      const operation = state.operation;
      const end = operation?.state ?? state.summary?.state ?? "failed";
      if (end === "succeeded" && install) {
        const result = (operation?.result ?? {}) as { readonly packages?: readonly string[]; readonly download_bytes?: number; readonly restart_required?: boolean };
        return <FactCard outlined fact={{ caption: props.bundle, title: t.installedTitle, lines: [t.installedLine(result.packages?.length ?? 0, result.download_bytes ?? 0), ...(result.restart_required === false ? [] : [t.restartHost])] }} />;
      }
      if (end === "succeeded") return <Saved operation={operation} props={props} t={t} />;
      const code = operation?.error?.code ?? state.summary?.error?.code ?? null;
      const message = operation?.error?.message ?? state.summary?.error?.message ?? end;
      const lines = code === "revision_conflict" ? [t.conflictSaved] : code === "impact_changed" ? [t.impactChanged] : end in t.endedOther ? [t.endedOther[end]!] : [t.failedLine(message)];
      return <FactCard outlined fact={{ caption: props.bundle, title: install ? t.planTitle : t.failedTitle, lines: [...lines, t.failedDraft] }} />;
    }
  }
}

function Installing({ operation, stale, t }: { readonly operation: OperationView; readonly stale: boolean; readonly t: Words }) {
  const progress = operation.progress;
  const lines = [
    t.phases[operation.phase] ?? operation.phase,
    progress !== null && progress.unit === "bytes" && progress.total !== null ? t.progress(progress.completed, progress.total) : null,
    progress?.item ? t.currentItem(progress.item) : null,
    operation.state === "cancel_requested" ? t.cancelAsked : null,
    stale ? t.notKnown.unreadable : null,
    t.installingLine,
  ].filter((line): line is string => line !== null);
  return <FactCard outlined fact={{ caption: operation.id, title: t.installingTitle, lines }} />;
}

/** A save that ended: what it wrote, what runs as the Host reports it, and the changes it did not
 * send, still a draft on this device; that draft not updated yet here (not read or not written),
 * said so: what it did not send stays in it. */
function Saved({ operation, props, t }: { readonly operation: OperationView | null; readonly props: BundleEditorProps; readonly t: Words }) {
  const { draft, finish, kept } = props.editor;
  const unfinished = finish === "failed" ? (t.draftNotUpdated[kept] ?? t.draftNotUpdated.unwritable!)(props.entry.name) : null;
  const left = draft === null || unfinished !== null ? 0 : draft.changes.length + draft.profiles.length + draft.conflicts.length + draft.profileConflicts.length;
  const written = ((operation?.result ?? {}) as { readonly files?: readonly { readonly name?: string }[] }).files ?? [];
  const avatar = props.connection.avatar;
  const running =
    avatar.freshness === "unknown"
      ? t.effectUnknown
      : avatar.value.state !== "running"
        ? t.notRunning
        : avatar.value.restart_required
          ? t.restartRequired
          : t.runningUnaffected;
  return (
    <Stack>
      <PageHeading title={t.savedTitle} lead={t.savedPreserved} />
      {unfinished !== null ? <Notice>{unfinished}</Notice> : null}
      <RowGroup>
        <InfoRow label={t.savedSettings} value={t.savedFiles(written.map((one) => one.name ?? "").filter(Boolean).join(", ") || props.bundle)} />
        <InfoRow label={t.runningAvatar} value={running} />
        {left > 0 ? <InfoRow label={t.unsavedChanges} value={t.stillDraft(left)} /> : null}
      </RowGroup>
    </Stack>
  );
}

export function BundleEditorScreen(props: BundleEditorProps) {
  const text = useText();
  const { language } = useLanguage();
  const t = text.editing;
  const { entry, editor, bundle, focus } = props;
  // Where it opens and its views return to: a service's address alone, else the overview.
  const home: EditorView = focus !== null && props.server === true ? { kind: "server", location: focus } : { kind: "overview" };
  const [view, setView] = useState<EditorView>(() => (focus === null || home.kind === "server" ? home : { kind: "section", section: focus.split(".")[0]! }));
  // What choosing a profile removes from the bundle, confirmed for the draft checked (null: not).
  const [confirmedFor, setConfirmedFor] = useState<Draft | null>(null);
  const form = editor.form.state === "read" ? editor.form.form : null;
  const draft = editor.draft;
  const back = (): void => setView(home);
  const asked = editor.asked;
  // The one setting a service's address page edits, checks and saves alone; only its own
  // conflict is left to decide here, every other change kept apart.
  const serverAt = home.kind === "server" ? home.location : null;
  const field = form !== null && serverAt !== null ? fieldAtLocation(sectionNodes(form).map((one) => one.node), serverAt) : null;
  const conflicts = draft === null ? [] : serverAt !== null ? draft.conflicts.filter((conflict) => locationOf(conflict.path) === serverAt) : draft.conflicts;
  const pending = draft !== null && (conflicts.length > 0 || (serverAt === null && draft.profileConflicts.length > 0));
  // Refused as the Host stopped or restarted: reconnecting to the same Host, then reviewed again.
  const stopped = asked.step === "refused" && asked.code === "host_stopping";
  const reconnect = useReconnect(props.connection, props.onReconnect, stopped ? asked.change : null);

  let title = t.title;
  let lead: string | undefined;
  let body: ReactNode;
  let actions: ButtonProps[] = [];
  const shell = (inner: string | null, content: ReactNode, footer: readonly ButtonProps[]) => (
    <HostShell entry={entry} page="setup" inner={inner ?? undefined} up={inner === null ? undefined : props.onBack} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions: footer }}>
      {content}
    </HostShell>
  );

  if (stopped) {
    // Nothing of it started, the draft kept: reviewed in the editor once the same Host is verified.
    const install = asked.change === "install";
    // An installation reviewed: its restored choices, then the latest plan, read again (MReview).
    const review = install
      ? () => {
          props.onDone();
          setView({ kind: "reviewInstall" });
        }
      : props.onDone;
    const shown = stoppedPage(reconnect.step, { host: entry.name, request: install ? t.requestInstall(bundle) : t.requestSave(bundle), kept: t.keptDraft, next: install ? t.nextInstall : t.nextSave, onReconnect: reconnect.reconnect, onBack: reconnect.back, onReview: review, onLater: props.onBack, t: text.stopping });
    return shell(bundle, <FactCard outlined fact={{ caption: bundle, title: shown.title, lines: [...shown.lines] }} />, shown.actions);
  }
  if (asked.step !== "idle") {
    // What was asked comes first: nothing new while it is held.
    const unknown = asked.step === "unknown";
    const ended = asked.step === "ended" || asked.step === "refused";
    const saved = asked.change === "save" && endedAs(asked) === "succeeded";
    const installed = asked.change === "install" && endedAs(asked) === "succeeded";
    // A save from a Setup, or any installation, goes on with the Setup: its next step, not a check.
    const onward = props.onContinue !== undefined && ((saved && props.inSetup === true) || installed) ? props.onContinue : null;
    actions = [
      ...(onward !== null ? [{ label: t.continueFlow, primary: true, onPress: () => onward(saved ? "save" : "install") }] : []),
      ...(asked.step === "accepted" && asked.change === "install" && asked.operation.cancellable ? [{ label: t.cancelInstall, danger: "quiet" as const, onPress: props.onCancel }] : []),
      ...(unknown || asked.step === "storage" || (asked.step === "accepted" && asked.stale) ? [{ label: t.checkStatus, primary: true, onPress: props.onCheckAsked }] : []),
      ...(unknown && asked.final ? [{ label: t.stopTracking, onPress: props.onDone }] : []),
      ...(saved ? [{ label: t.editAgain, primary: onward === null, onPress: props.onDone }] : ended ? [{ label: t.backToEditing, primary: onward === null, onPress: props.onDone }] : []),
      { label: t.backToSetup, onPress: props.onBack },
    ];
    // Saved, its draft not updated on this device yet: only that done again, nothing sent again.
    if (saved && editor.finish === "failed") actions = [{ label: t.updateDraftAgain, primary: true, onPress: props.onRead }, { label: t.backToSetup, onPress: props.onBack }];
    return shell(
      bundle,
      <Stack>
        <PageHeading title={t.title} lead={t.lead(bundle)} activity={trackedActivity(asked)} />
        <Asked state={asked} props={props} t={t} />
      </Stack>,
      actions,
    );
  }

  if (form !== null && draft === null && editor.kept === "unreadable") {
    // The draft kept here not read: none shown or made over it, nothing written; read again.
    return shell(bundle, <FactCard outlined fact={{ caption: bundle, title: t.draftUnreadableTitle, lines: [t.draftUnreadable] }} />, [{ label: t.readDraftAgain, primary: true, onPress: props.onRead }, { label: t.backToSetup, onPress: props.onBack }]);
  }
  if (form === null || draft === null) {
    const failed = editor.form.state === "failed" ? editor.form : null;
    const offline = failed !== null && (failed.code === "unreachable" || failed.code === "timeout");
    const lines = failed === null ? [t.readingLine] : offline ? [t.offlineLine] : [t.formRefused, failed.message];
    body = <FactCard outlined fact={{ caption: bundle, title: failed === null ? t.reading : offline ? t.offlineTitle : failed.code, lines }} />;
    const origins = (failed?.details as { readonly origins?: readonly { readonly location: string; readonly problem: string; readonly file: string | null; readonly line: number | null }[] } | null)?.origins ?? [];
    return shell(
      bundle,
      <View style={styles.stack}>
        {body}
        {origins.length > 0 ? (
          <RowGroup>
            {origins.map((origin) => {
              const file = origin.file === null ? null : origin.file.replace(/^configs\//, "").replace(/\.ya?ml$/, "");
              return <SettingRow key={origin.location} label={origin.location} detail={[origin.problem, origin.file, origin.line === null ? null : t.written(origin.line)].filter((one): one is string => one !== null).join(" · ")} value={t.openFile} onPress={() => (file === null ? undefined : props.onOpenFile(file, origin.line))} />;
            })}
          </RowGroup>
        ) : null}
      </View>,
      failed === null ? [{ label: t.backToSetup, onPress: props.onBack }] : [{ label: t.checkAgain, primary: true, onPress: props.onRead }, { label: t.backToSetup, onPress: props.onBack }],
    );
  }

  const notices = [
    editor.kept === "unwritable" ? t.draftUnwritable : null,
    editor.parts?.environment?.restart_required ? t.restartPending : null,
  ].filter((notice): notice is string => notice !== null);
  const done = { label: t.done, primary: true, onPress: back };

  switch (view.kind) {
    case "model": {
      const model = form.models.find((one) => keyOf(one.path) === view.key);
      title = model === undefined ? t.models : model.path.includes("tasks") ? t.modelOf(model.path[model.path.length - 1]!) : model.path.join(".");
      const waiting = model === undefined ? null : switching(draft, model.path[0]!);
      body =
        model === undefined ? null : waiting !== null ? (
          <SwitchNotice draft={draft} section={model.path[0]!} t={t} />
        ) : model.kind === "setting" ? (
          <AskedEditor setting={model} value={shownValue(draft, form, model.path)} onSet={(value) => props.onSet(model.path, value)} />
        ) : model.kind === "server" ? (
          <ServerEditor setting={model} value={shownValue(draft, form, model.path)} keyValue={shownValue(draft, form, model.key_path)} onSet={props.onSet} />
        ) : (
          <TaskModelEditor model={model} valueOf={(path) => shownValue(draft, form, path)} onSet={props.onSet} />
        );
      actions = [done];
      break;
    }
    case "part": {
      const part = form.parts.find((one) => one.location === view.location)!;
      const path = part.location.split(".");
      const value = shownValue(draft, form, path);
      const waiting = switching(draft, path[0]!);
      title = part.title;
      if (waiting !== null) {
        body = <SwitchNotice draft={draft} section={path[0]!} t={t} />;
        actions = [done];
        break;
      }
      body = (
        <View style={styles.stack}>
          <Text style={styles.note}>{part.location}</Text>
          <RowGroup>
            {part.offered.map((one) => (
              <SettingRow key={one.name} label={one.name} detail={one.installed ? (value === one.name ? t.current : undefined) : `${t.notInstalled}${one.package !== null ? ` · ${t.installs(one.package)}` : ""}`} value={value === one.name ? "✓" : ""} onPress={() => props.onSet(path, one.name)} />
            ))}
            {typeof value === "string" && !part.offered.some((one) => one.name === value) ? <SettingRow label={t.asWritten(value)} value="✓" /> : null}
            {part.optional ? <SettingRow label={t.off} value={value === null ? "✓" : ""} onPress={() => props.onSet(path, null)} /> : null}
          </RowGroup>
        </View>
      );
      actions = [done];
      break;
    }
    case "profiles": {
      const section = form.sections.find((one) => one.section === view.section)!;
      const shared = form.files.find((file) => file.name === section.file)?.bundles.filter((name) => name !== bundle) ?? [];
      const chosen = draft.profiles.find((one) => one.section === view.section);
      const left = undecided(draft, view.section) !== null;
      const blocked = left || changedIn(draft, view.section);
      title = t.profileOf(sectionTitle(form, view.section));
      body = (
        <View style={styles.stack}>
          {shared.length > 0 ? <Notice>{t.sharedImpact([bundle, ...shared].join(", "))}</Notice> : null}
          {left ? <SwitchNotice draft={draft} section={view.section} t={t} /> : blocked ? <Notice>{t.switchBlocked}</Notice> : null}
          {chosen !== undefined ? <SwitchImpact form={form} draft={draft} section={view.section} t={t} /> : null}
          <ProfilesEditor section={view.section} current={section.file} chosen={chosen === undefined ? undefined : chosen.name} profiles={form.profiles} onChoose={(name) => (blocked ? undefined : props.onChoose(view.section, name))} />
        </View>
      );
      actions = [done];
      break;
    }
    case "server": {
      // The address alone, at the field typing the setting its module says it is written at, the
      // rest of the draft and the files kept as they are; no field types it (the files changed
      // since the check), said so, back to the Setup to check again.
      const nodes = sectionNodes(form).map((one) => one.node);
      if (field === null) {
        title = sectionTitle(form, view.location.split(".")[0]!);
        body = <Notice>{t.serverMissing(view.location)}</Notice>;
        actions = [{ label: t.backToSetup, primary: true, onPress: props.onBack }];
        break;
      }
      const section = field.path[0]!;
      const held = form.sections.find((one) => one.section === section);
      const file = held?.file ?? bundle;
      const shownOf = held?.shown;
      const waiting = switching(draft, section);
      title = t.editServer;
      lead = `${entry.name} · ${bundle}`;
      body =
        waiting !== null ? (
          <SwitchNotice draft={draft} section={section} t={t} />
        ) : (
          <View style={styles.stack}>
            <SettingsGroup title={`${(shownOf && localized(shownOf.title, language)) ?? sectionTitle(form, section)} · ${bundle}`}>
              <RowGroup>
                <InfoRow label={t.server} value={groupOf(nodes, field.path)?.title ?? sectionTitle(form, section)} />
              </RowGroup>
              <FieldEditor
                node={{ ...field, title: t.serverAddress, description: null }}
                value={shownValue(draft, form, field.path)}
                changed={changeAt(draft, field.path) !== null}
                onSet={(value) => props.onSet(field.path, value)}
                onUnset={() => props.onUnset(field.path)}
                onRevert={() => props.onRevert(field.path)}
              />
              <RowGroup>
                <InfoRow label={t.saveTo} value={`${entry.name} · ${file}`} />
              </RowGroup>
            </SettingsGroup>
            {pending ? (
              <RowGroup>
                <SettingRow label={t.addressChanged} detail={t.addressCompare} value={t.compareAddresses} onPress={() => setView({ kind: "conflicts" })} />
              </RowGroup>
            ) : null}
            <Text style={styles.note}>{t.serverNote}</Text>
          </View>
        );
      const typed = changeAt(draft, field.path) !== null;
      actions = [
        {
          label: t.reviewChanges,
          primary: true,
          disabled: !typed || pending,
          hint: typed ? undefined : t.noChanges,
          onPress: () => {
            props.onCheck();
            setView({ kind: "review" });
          },
        },
        // Cancelled: this address as the draft held it when the page opened, nothing else changed.
        { label: t.cancelEdit, onPress: () => (props.onRestore(), props.onBack()) },
      ];
      break;
    }
    case "section": {
      const found = sectionNodes(form).find((one) => one.section.section === view.section);
      const waiting = switching(draft, view.section);
      title = sectionTitle(form, view.section);
      body =
        waiting !== null ? (
          <SwitchNotice draft={draft} section={view.section} t={t} />
        ) : found === undefined ? null : (
          <NodeEditor node={found.node} form={form} draft={draft} props={props} focus={focus} />
        );
      actions = [done];
      break;
    }
    case "conflicts": {
      if (field !== null) {
        // The address the file holds changed since it was typed: the two compared, the person's
        // kept and checked again, or the latest kept; nothing else of the draft decided here.
        const conflict = conflicts[0];
        title = t.addressChanged;
        lead = `${entry.name} · ${bundle}`;
        body =
          conflict === undefined ? null : (
            <View style={styles.stack}>
              <RowGroup>
                <InfoRow label={t.yourEdit} value={shown(conflict.mine.remove ? undefined : conflict.mine.value, t)} />
                <InfoRow label={t.latestOn(entry.name)} value={shown(conflict.theirs, t)} />
              </RowGroup>
              <Text style={styles.note}>{t.addressCompare}</Text>
            </View>
          );
        actions =
          conflict === undefined
            ? [{ label: t.backToEditing, primary: true, onPress: back }]
            : [
                {
                  label: t.reviewMine,
                  primary: true,
                  onPress: () => {
                    props.onDecide(conflict.path, "mine");
                    props.onCheck();
                    setView({ kind: "review" });
                  },
                },
                { label: t.keepLatest, onPress: () => (props.onDecide(conflict.path, "theirs"), back()) },
                { label: t.decideLater, onPress: props.onBack },
              ];
        break;
      }
      title = t.conflictTitle;
      body = (
        <View style={styles.stack}>
          <Text style={styles.note}>{t.conflictLead}</Text>
          {draft.conflicts.map((conflict) => (
            <SettingsGroup key={keyOf(conflict.path)} title={conflict.path.join(".")}>
              <RowGroup>
                <InfoRow label={t.yourDraft} value={shown(conflict.mine.remove ? undefined : conflict.mine.value, t)} />
                <InfoRow label={t.latest(entry.name)} value={shown(conflict.theirs, t)} />
              </RowGroup>
              <ButtonRow>
                <Button label={t.keepMine} onPress={() => props.onDecide(conflict.path, "mine")} />
                <Button label={t.useSaved} onPress={() => props.onDecide(conflict.path, "theirs")} />
              </ButtonRow>
            </SettingsGroup>
          ))}
          {draft.profileConflicts.map((conflict) => (
            <SettingsGroup key={conflict.section} title={t.profileOf(conflict.section)}>
              <RowGroup>
                <InfoRow label={t.yourDraft} value={conflict.mine.name === null ? t.writtenInBundle : `profiles/${conflict.mine.name}`} />
                <InfoRow label={t.latest(entry.name)} value={conflict.theirs} />
              </RowGroup>
              {changedIn(draft, conflict.section) ? <Notice>{t.switchBlocked}</Notice> : null}
              <ButtonRow>
                <Button label={t.keepMine} disabled={changedIn(draft, conflict.section)} onPress={() => props.onDecideProfile(conflict.section, "mine")} />
                <Button label={t.useSaved} onPress={() => props.onDecideProfile(conflict.section, "theirs")} />
              </ButtonRow>
            </SettingsGroup>
          ))}
        </View>
      );
      actions = [{ label: t.decideLater, onPress: back }];
      break;
    }
    case "review": {
      const review = editor.review;
      title = review.state === "checked" ? (field !== null ? t.reviewAddress : t.impactTitle) : review.state === "refused" ? t.issueTitle : review.state === "none" ? t.changedTitle : t.checkingTitle;
      lead = review.state === "checked" ? (field !== null ? `${entry.name} · ${bundle}` : t.preserved) : review.state === "refused" ? t.issueLead : undefined;
      const replaced = review.state === "checked" ? review.draft.profiles.filter((profile) => replacing(review.draft, profile)) : [];
      const confirmed = review.state === "checked" && confirmedFor === review.draft;
      body = (
        <View style={styles.stack}>
          {field !== null && review.state === "checked" ? <AddressReview form={form} draft={review.draft} path={field.path} checked={review.review} host={entry.name} t={t} /> : null}
          <Review form={form} review={review} props={props} t={t} setView={setView} reaches={field === null} />
          {replaced.length > 0 && review.state === "checked" ? (
            <SettingsGroup title={t.replacingTitle}>
              {replaced.map((profile) => (
                <SwitchImpact key={profile.section} form={form} draft={review.draft} section={profile.section} t={t} />
              ))}
              <Toggle label={t.replacingConfirm} value={confirmed} onChange={(on) => setConfirmedFor(on ? review.draft : null)} />
            </SettingsGroup>
          ) : null}
        </View>
      );
      actions =
        review.state === "checked"
          ? [{ label: t.saveChanges, primary: true, disabled: replaced.length > 0 && !confirmed, onPress: () => props.onSave({ replacing: confirmed }) }, { label: t.backToEditing, onPress: back }]
          : review.state === "refused" && review.code === "revision_conflict" && pending
            ? [{ label: t.decideLater, primary: true, onPress: () => setView({ kind: "conflicts" }) }, { label: t.backToEditing, onPress: back }]
            : review.state === "none"
              ? [{ label: t.checkAgainChanges, primary: true, disabled: pending || (field !== null ? changeAt(draft, field.path) === null : empty(draft)), onPress: props.onCheck }, { label: t.backToEditing, onPress: back }]
              : [{ label: t.backToEditing, primary: review.state === "refused", onPress: back }];
      break;
    }
    case "plan": {
      const review = editor.review.state === "checked" ? editor.review.review : null;
      const lacking = review === null ? form.unavailable.map((one) => ({ what: `${one.location}: ${one.implementation}`, packages: one.package === null ? [] : [one.package] })) : missing(review);
      const read = editor.plan;
      const plan = read.state === "planned" && read.draft === draft ? read.plan : null;
      // Installed only as the Host planned it for this draft: room enough, a machine it runs on.
      const blocked = plan === null || plan.room_bytes < plan.needs_bytes || plan.machine.length > 0 || plan.unpublished;
      const installs = editor.parts?.installs === true && form.installs && read.state !== "refused";
      title = t.planTitle;
      body = (
        <View style={styles.stack}>
          <Text style={styles.note}>{review === null ? t.planSaved : t.planLead}</Text>
          <RowGroup>
            {lacking.map((one) => (
              <InfoRow key={one.what} label={one.what} value={one.packages.join(", ")} />
            ))}
          </RowGroup>
          {read.state === "planning" || (read.state === "planned" && plan === null) ? <FactCard outlined fact={{ caption: bundle, title: t.planning, lines: [] }} /> : null}
          {read.state === "refused" ? <Notice>{`${t.noInstall} · ${read.message}`}</Notice> : null}
          {plan !== null ? (
            <RowGroup>
              <InfoRow label={t.planPackages} value={t.planCount(plan.packages, plan.download_bytes)} lines={plan.holds ? [t.planHolds] : []} />
              <InfoRow label={t.planLocal} value={t.planUpTo(plan.local_inference_packages, plan.local_inference_up_to_bytes)} />
              <InfoRow label={t.planRoom} value={t.planSpace(plan.needs_bytes, plan.room_bytes)} />
            </RowGroup>
          ) : null}
          {plan !== null && plan.room_bytes < plan.needs_bytes ? <Notice>{t.planMoreSpace}</Notice> : null}
          {plan !== null && plan.machine.length > 0 ? <Notice>{t.planMachine(plan.machine.join("; "))}</Notice> : null}
          {plan !== null && plan.unpublished ? <Notice>{t.planUnpublished}</Notice> : null}
          <Text style={styles.note}>{installs ? `${t.weights} ${t.planRestart}` : t.noInstall}</Text>
        </View>
      );
      actions = installs
        ? [{ label: t.installPackages, primary: true, disabled: blocked, onPress: props.onInstall }, { label: t.planAgain, onPress: props.onPlan }, { label: t.changeSettings, onPress: back }]
        : [{ label: t.changeSettings, primary: true, onPress: back }];
      break;
    }
    case "reviewInstall": {
      // The plan read before the Host stopped is not the latest: read again, then confirmed.
      title = t.reviewInstallTitle;
      body = (
        <View style={styles.stack}>
          <SettingsGroup title={bundle}>
            <RowGroup>
              <SettingRow label={t.restoredChoices} detail={`${bundle} · ${t.changed(draft.changes.length + draft.profiles.length)}`} />
              <SettingRow label={entry.name} detail={t.readLatestPlan} />
              <SettingRow label={t.beforeInstalling} detail={t.checkSpace} />
            </RowGroup>
          </SettingsGroup>
          <Text style={styles.note}>{t.reviewInstallNote}</Text>
        </View>
      );
      const current = () => {
        setView({ kind: "plan" });
        props.onPlan();
      };
      actions = [
        { label: t.viewPlan, primary: true, onPress: current },
        { label: t.backToSetup, onPress: props.onBack },
      ];
      break;
    }
    case "leave": {
      title = t.leaveTitle;
      body = <FactCard outlined fact={{ caption: bundle, title: t.changed(draft.changes.length + draft.profiles.length), lines: [t.leaveLine] }} />;
      actions = [
        { label: t.keepEditing, primary: true, onPress: back },
        { label: t.keepDraft, onPress: props.onBack },
        { label: t.discard, danger: "quiet", onPress: () => (props.onDiscard(), props.onBack()) },
      ];
      break;
    }
    case "overview": {
      const count = draft.changes.length + draft.profiles.length;
      body = (
        <Stack>
          <PageHeading title={t.title} lead={t.lead(bundle)} />
          {notices.map((notice) => (
            <Notice key={notice}>{notice}</Notice>
          ))}
          {pending ? <SettingRow label={t.conflictTitle} detail={t.undecided(draft.conflicts.length + draft.profileConflicts.length)} onPress={() => setView({ kind: "conflicts" })} /> : null}
          <Overview form={form} draft={draft} props={props} setView={setView} />
        </Stack>
      );
      actions = [
        {
          label: t.checkChanges,
          primary: true,
          disabled: empty(draft) || pending,
          hint: empty(draft) ? t.noChanges : undefined,
          onPress: () => {
            props.onCheck();
            setView({ kind: "review" });
          },
        },
        ...(count > 0 ? [{ label: t.discard, danger: "quiet" as const, onPress: props.onDiscard }] : []),
        { label: t.backToSetup, onPress: () => (empty(draft) ? props.onBack() : setView({ kind: "leave" })) },
      ];
      return shell(bundle, body, actions);
    }
  }
  return shell(
    bundle,
    <Stack>
      <PageHeading title={title} lead={lead} />
      {body}
    </Stack>,
    actions,
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.md },
  group: { gap: space.sm },
  groupTitle: { ...type.labelMedium, color: colors.text },
  field: { gap: space.xs, padding: space.xs, borderRadius: 8 },
  focused: { borderWidth: 1, borderColor: colors.accent },
  note: { ...type.body, color: colors.textSecondary },
});
