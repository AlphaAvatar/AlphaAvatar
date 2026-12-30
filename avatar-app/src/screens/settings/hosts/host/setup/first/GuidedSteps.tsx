/**
 * A first Setup's first four steps, each a page of its own (Setup · 01 Parts, 02 Install, 03
 * Capabilities, 04 Models, "Step n of 5"), over the bundle's form and the person's draft as this
 * device keeps it (`SetupEditor`): the profile each section is written in, by layer; what
 * installing the parts needs, then installing them; the capabilities and the packages their local
 * inference needs, then installing those; the models of the parts selected and the capabilities on,
 * then saving the draft. Each step's page shows the work it asked of the Host as the Host answers
 * it, a page left and shown again included; what is shown comes from the Host's answers alone, and
 * the names of settings from their modules (`shown`), never from guesses. Moving on is the route's
 * (`onAdvance`), once what the step needs is done.
 */
import { useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { Body, Notice, PageHeading, ProgressBar } from "../../../../../../components/content/blocks";
import { Toggle, type ButtonProps } from "../../../../../../components/controls/inputs";
import { RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { localized, useLanguage, useText } from "../../../../../../i18n";
import type { AskedSetting, FormPart, InstallPlan, ServerSetting, SetupForm, Shown, TaskModel } from "../../../../../../protocol";
import type { Draft } from "../../../../../../services/hosts/host/setup/edit/draft";
import type { FlowStage } from "../../../../../../services/hosts/host/setup/edit/drafts";
import type { Path } from "../../../../../../services/hosts/host/setup/edit/form-model";
import type { InstallStage, SetupEditorState } from "../../../../../../services/hosts/host/setup/edit/setup-editor";
import { empty, endedAs, keyOf, shownValue } from "../../../../../../services/react";
import { colors, space } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import type { HostPageProps } from "../../page";
import { AskedEditor, ProfilesEditor, ServerEditor, TaskModelEditor } from "../edit/fields";

/** The steps these pages are, by their place among a Setup's five. */
export type GuidedStage = "parts" | "install" | "capabilities" | "models";

const STEP_NUMBER: Readonly<Record<GuidedStage, number>> = { parts: 1, install: 2, capabilities: 3, models: 4 };
const STEP_COUNT = 5;

export interface GuidedStepsProps extends HostPageProps {
  readonly bundle: string;
  readonly stage: GuidedStage;
  readonly editor: SetupEditorState;
  readonly onChoose: (section: string, name: string | null) => void;
  readonly onDecideProfile: (section: string, keep: "mine" | "theirs") => void;
  readonly onSet: (path: Path, value: unknown) => void;
  /** Read the form again (it could not be read). */
  readonly onRead: () => void;
  /** Read what installing would do at `stage`, again (its reading failed). */
  readonly onPlan: (stage: InstallStage) => void;
  readonly onInstall: () => void;
  readonly onCancel: () => void;
  /** Read again what was asked and is not known. */
  readonly onCheckAsked: () => void;
  /** What was asked ended and was shown, or no reading can tell what it did: let go. */
  readonly onDone: () => void;
  /** The local inference packages installed and shown: on to the models. */
  readonly onInstalled: () => void;
  /** Save the draft: checked, then saved, as the Host answers. */
  readonly onSave: () => void;
  readonly onAdvance: (stage: FlowStage) => void;
  /** Leave the Setup's pages (kept where it stands). */
  readonly onLeave: () => void;
}

/** What a module names `shown` in the language shown, else `fallback`. */
function named(shown: Shown | null | undefined, language: Parameters<typeof localized>[1], fallback: string): string {
  return (shown && localized(shown.title, language)) ?? fallback;
}

/** The part whose section holds `path`, among the form's parts. */
function partOf(parts: readonly FormPart[], path: readonly string[]): FormPart | null {
  return parts.find((part) => {
    const section = part.location.split(".").slice(0, -1);
    return section.length > 0 && section.every((key, index) => path[index] === key);
  }) ?? null;
}

/** A step's page: its number and name, the bundle, what it shows, and its actions. */
function StepPage({ props, title, children, actions, inner }: { readonly props: GuidedStepsProps; readonly title?: string; readonly children: React.ReactNode; readonly actions: readonly ButtonProps[]; readonly inner?: string }) {
  const t = useText().guided;
  const { entry, stage, bundle } = props;
  const n = STEP_NUMBER[stage];
  const name = t.stepNames[stage] ?? stage;
  return (
    <HostShell entry={entry} page="setup" inner={inner ?? name} up={props.onLeave} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <View style={styles.stack}>
        <PageHeading title={title ?? t.stepTitle(n, name)} lead={t.stepOf(n, STEP_COUNT, bundle)} />
        {props.editor.kept !== "kept" ? <Notice>{t.notKept}</Notice> : null}
        {children}
      </View>
    </HostShell>
  );
}

/** A plan's figures, as the Host read them for this stage. */
function PlanRows({ plan, host }: { readonly plan: InstallPlan; readonly host: string }) {
  const t = useText().guided;
  const upper = plan.needs_bytes > 0 ? plan.needs_bytes / 4 : plan.download_bytes + plan.local_inference_up_to_bytes;
  return (
    <>
      <SettingsGroup title={t.installation}>
        <RowGroup>
          <SettingRow label={t.packages} detail={t.packagesNow(plan.packages, plan.local_inference_packages)} />
          <SettingRow label={t.download} detail={t.downloadNow(plan.download_bytes, plan.local_inference_up_to_bytes)} />
        </RowGroup>
      </SettingsGroup>
      <SettingsGroup title={t.storageOn(host)}>
        <RowGroup>
          <SettingRow label={t.spaceCheck} detail={t.spaceBasis(upper)} />
          <SettingRow label={t.freeSpace} detail={t.spaceNeeded(plan.needs_bytes, plan.room_bytes)} />
        </RowGroup>
      </SettingsGroup>
    </>
  );
}

/** Why a plan cannot be installed as it is, or null. */
function blocked(plan: InstallPlan, t: ReturnType<typeof useText>["guided"]): string | null {
  if (plan.machine.length > 0) return t.machine(plan.machine.join("; "));
  if (plan.unpublished) return t.unpublished;
  if (plan.needs_bytes > plan.room_bytes) return t.spaceShort;
  return null;
}

/** An installation under way, as the Host reports it: its phase, the bytes of what it fetches and
 * the item it is at; a total only where the Host gives one. */
function Installing({ props, note }: { readonly props: GuidedStepsProps; readonly note: string }) {
  const t = useText().guided;
  const asked = props.editor.asked;
  const operation = asked.step === "accepted" ? asked.operation : null;
  const progress = operation?.progress ?? null;
  const counted = progress !== null && progress.unit === "bytes" && progress.total !== null && progress.total > 0;
  return (
    <View style={styles.stack}>
      <RowGroup>
        <SettingRow label={t.phase} detail={operation === null ? t.phases.queued! : (t.phases[operation.phase] ?? operation.phase)} />
        {counted ? <SettingRow label={t.totalProgress} detail={t.progressOf(progress.completed, progress.total!)} /> : null}
        {progress?.item ? <SettingRow label={t.currentDownload} detail={progress.item} /> : null}
      </RowGroup>
      {counted ? <ProgressBar completed={progress.completed} total={progress.total!} label={t.totalProgress} /> : <ActivityIndicator color={colors.progress} accessibilityLabel={t.phase} />}
      <Body>{note}</Body>
    </View>
  );
}

/** What was asked of the Host and is not under way, as it stands: read back, refused, or not known;
 * null where nothing asked needs showing. */
function askedPage(props: GuidedStepsProps, t: ReturnType<typeof useText>["guided"], retry: () => void): { readonly lines: readonly string[]; readonly actions: readonly ButtonProps[]; readonly title: string } | null {
  const asked = props.editor.asked;
  const leave: ButtonProps = { label: t.leave, onPress: props.onLeave };
  const install = asked.step !== "idle" && asked.change === "install";
  if (asked.step === "storage") return { title: t.notKept, lines: [], actions: [{ label: t.readAgain, primary: true, onPress: props.onCheckAsked }, leave] };
  if (asked.step === "reading") return { title: install ? t.installUnknown : t.saveUnknown, lines: [install ? t.installUnknownLine : t.saveUnknownLine], actions: [leave] };
  if (asked.step === "unknown") {
    const stop: ButtonProps[] = asked.final ? [{ label: t.stopTracking, onPress: props.onDone }] : [];
    return { title: install ? t.installUnknown : t.saveUnknown, lines: [install ? t.installUnknownLine : t.saveUnknownLine], actions: [{ label: install ? t.checkInstall : t.checkSave, primary: true, onPress: props.onCheckAsked }, ...stop, leave] };
  }
  if (asked.step === "refused") {
    const line = asked.code === "host_stopping" ? t.installStopping : String((asked.details as { readonly message?: string } | null)?.message ?? asked.code);
    return { title: install ? t.installFailed : t.saveRefused, lines: [line], actions: [{ label: t.tryAgain, primary: true, onPress: () => (props.onDone(), retry()) }, leave] };
  }
  return null;
}

/** 01 Parts: the bundle, and where each layer's sections are written, chosen by section. */
function PartsStep({ props, form, draft }: { readonly props: GuidedStepsProps; readonly form: SetupForm; readonly draft: Draft }) {
  const text = useText();
  const t = text.guided;
  const { language } = useLanguage();
  const [view, setView] = useState<{ readonly layer: string } | { readonly section: string } | null>(null);
  const titleOf = (section: string) => named(form.sections.find((one) => one.section === section)?.shown, language, form.sections.find((one) => one.section === section)?.title ?? section);
  const sourceOf = (section: string) => {
    const chosen = draft.profiles.find((one) => one.section === section);
    const file = chosen === undefined ? (form.sections.find((one) => one.section === section)?.file ?? "") : chosen.name === null ? `bundles/${props.bundle}` : `profiles/${chosen.name}`;
    return file.startsWith("bundles/") ? null : file.replace(/^profiles\//, "");
  };
  const layered = form.sections.filter((section) => section.layer !== null);
  const groups = [...new Set(layered.map((section) => section.layer!.split("/")[0]!))];
  const listed: ButtonProps = { label: t.continue, primary: true, onPress: () => setView(null) };

  if (view !== null && "section" in view) {
    const section = form.sections.find((one) => one.section === view.section);
    const conflict = draft.profileConflicts.find((one) => one.section === view.section);
    return (
      <StepPage props={props} inner={titleOf(view.section)} actions={[{ label: t.continue, primary: true, onPress: () => setView(section?.layer ? { layer: section.layer.split("/")[0]! } : null) }]}>
        <SettingsGroup title={t.chooseProfile}>
          {conflict !== undefined ? <Notice>{t.conflicts}</Notice> : null}
          <ProfilesEditor section={view.section} current={section?.file ?? ""} chosen={draft.profiles.find((one) => one.section === view.section)?.name} profiles={form.profiles} onChoose={(name) => props.onChoose(view.section, name)} />
        </SettingsGroup>
      </StepPage>
    );
  }
  if (view !== null && "layer" in view) {
    const sections = layered.filter((section) => section.layer!.split("/")[0] === view.layer);
    return (
      <StepPage props={props} inner={t.layers[view.layer] ?? view.layer} actions={[listed]}>
        <RowGroup>
          {sections.map((section) => (
            <SettingRow key={section.section} label={titleOf(section.section)} detail={sourceOf(section.section) ?? t.writtenIn(props.bundle)} onPress={() => setView({ section: section.section })} />
          ))}
        </RowGroup>
      </StepPage>
    );
  }

  const avatarId = (form.values as { readonly avatar?: { readonly id?: unknown } }).avatar?.id;
  const undecided = draft.profileConflicts.length > 0 || draft.conflicts.length > 0;
  return (
    <StepPage props={props} actions={[{ label: t.continueToInstall, primary: true, disabled: undecided, onPress: () => props.onAdvance("install") }, { label: t.backToSetup, onPress: props.onLeave }]}>
      <SettingsGroup title={t.bundle}>
        <RowGroup>
          <SettingRow label={props.bundle} detail={typeof avatarId === "string" ? t.avatarId(avatarId) : undefined} />
        </RowGroup>
      </SettingsGroup>
      <SettingsGroup title={t.profiles}>
        <RowGroup>
          {groups.map((group) => {
            const sections = layered.filter((section) => section.layer!.split("/")[0] === group);
            const sources = [...new Set(sections.map((section) => sourceOf(section.section)).filter((name): name is string => name !== null))];
            const where = sources.length === 0 ? props.bundle : `${props.bundle} · ${t.profilesIn(sources)}`;
            return <SettingRow key={group} label={t.layers[group] ?? group} detail={`${where} · ${t.sectionsOf(sections.map((section) => titleOf(section.section)))}`} onPress={() => setView({ layer: group })} />;
          })}
        </RowGroup>
      </SettingsGroup>
      {undecided ? <Notice>{t.conflicts}</Notice> : null}
    </StepPage>
  );
}

/** 02 Install: what installing the parts needs, as the Host plans it; then installing them. */
function InstallStep({ props, form }: { readonly props: GuidedStepsProps; readonly form: SetupForm }) {
  const t = useText().guided;
  const host = props.entry.name;
  const { asked, plan } = props.editor;
  const leave: ButtonProps = { label: t.leave, onPress: props.onLeave };
  const change: ButtonProps = { label: t.changeParts, onPress: () => props.onAdvance("parts") };
  if (asked.step === "sending" || (asked.step === "accepted" && asked.change === "install")) {
    const cancel: ButtonProps = { label: t.cancelInstall, disabled: asked.step !== "accepted" || !asked.operation.cancellable, onPress: props.onCancel };
    return (
      <StepPage props={props} title={t.installing} actions={[cancel, leave]}>
        <Installing props={props} note={t.leaveInstalling} />
      </StepPage>
    );
  }
  if (asked.step === "ended" && asked.change === "install") {
    const end = endedAs(asked);
    if (end === "succeeded") return <StepPage props={props} title={t.installing} actions={[leave]}><ActivityIndicator color={colors.progress} /></StepPage>;
    const failed = end === "canceled" ? [t.installCanceledLine] : [asked.operation?.error?.message ?? t.installFailed];
    return (
      <StepPage props={props} title={end === "canceled" ? t.installCanceled : t.installFailed} actions={[{ label: t.tryAgain, primary: true, onPress: () => (props.onDone(), props.onPlan("parts")) }, change]}>
        <Body>{failed.join(" ")}</Body>
      </StepPage>
    );
  }
  const shown = askedPage(props, t, () => props.onPlan("parts"));
  if (shown !== null) return <StepPage props={props} title={shown.title} actions={shown.actions}><Body>{shown.lines.join(" ")}</Body></StepPage>;

  if (plan.state === "refused") {
    // This Host's Setup installs nothing (it runs from source): what is installed is what it has.
    if (!form.installs) {
      const missing = form.unavailable.map((one) => one.location).join(", ");
      return (
        <StepPage props={props} title={t.noInstall} actions={missing === "" ? [{ label: t.continue, primary: true, onPress: () => props.onAdvance("capabilities") }, change] : [change, leave]}>
          <Body>{missing === "" ? t.noInstallLine : t.missingParts(missing)}</Body>
        </StepPage>
      );
    }
    return (
      <StepPage props={props} actions={[{ label: t.tryAgain, primary: true, onPress: () => props.onPlan("parts") }, change]}>
        <Notice>{t.planRefused(plan.message)}</Notice>
      </StepPage>
    );
  }
  if (plan.state !== "planned" || plan.stage !== "parts" || plan.draft !== props.editor.draft) {
    return (
      <StepPage props={props} actions={[{ label: t.installAndContinue, primary: true, disabled: true, busy: t.planning, onPress: () => undefined }, change]}>
        <Body>{t.planning}</Body>
      </StepPage>
    );
  }
  if (plan.plan.holds) {
    return (
      <StepPage props={props} actions={[{ label: t.continue, primary: true, onPress: () => props.onAdvance("capabilities") }, change]}>
        <SettingsGroup title={t.installation}>
          <RowGroup>
            <SettingRow label={t.held} detail={t.heldLine} />
          </RowGroup>
        </SettingsGroup>
      </StepPage>
    );
  }
  const refusal = blocked(plan.plan, t);
  return (
    <StepPage props={props} actions={[{ label: t.installAndContinue, primary: true, disabled: refusal !== null, onPress: props.onInstall }, change]}>
      <PlanRows plan={plan.plan} host={host} />
      {refusal !== null ? <Notice>{refusal}</Notice> : null}
      <Body>{t.installNote}</Body>
    </StepPage>
  );
}

/** The default as the connection last read the Host's configurations (no read of its own). */
function DefaultRow({ props }: { readonly props: GuidedStepsProps }) {
  const t = useText().guided;
  const configs = props.connection.configs;
  if (configs.freshness === "unknown") return null;
  const current = configs.value.default_bundle;
  return (
    <SettingsGroup title={props.bundle}>
      <RowGroup>
        <SettingRow label={t.notEnabled} detail={current === null ? t.noDefault : t.defaultIs(current)} />
      </RowGroup>
    </SettingsGroup>
  );
}

/** 03 Capabilities: each switch, by the section it is in; the local inference its choices need,
 * recalculated as they change; then those packages installed. */
function CapabilitiesStep({ props, form, draft }: { readonly props: GuidedStepsProps; readonly form: SetupForm; readonly draft: Draft }) {
  const t = useText().guided;
  const { language } = useLanguage();
  const host = props.entry.name;
  const { asked, plan } = props.editor;
  const leave: ButtonProps = { label: t.leave, onPress: props.onLeave };
  if (asked.step === "sending" || (asked.step === "accepted" && asked.change === "install")) {
    const cancel: ButtonProps = { label: t.cancelInstall, disabled: asked.step !== "accepted" || !asked.operation.cancellable, onPress: props.onCancel };
    return (
      <StepPage props={props} actions={[cancel, leave]}>
        <SettingsGroup title={t.phaseTwo}>
          <Installing props={props} note={t.secondInstalling} />
        </SettingsGroup>
        <DefaultRow props={props} />
      </StepPage>
    );
  }
  if (asked.step === "ended" && asked.change === "install") {
    const end = endedAs(asked);
    if (end === "succeeded") {
      const result = asked.operation?.result as { readonly packages?: readonly string[]; readonly download_bytes?: number } | null | undefined;
      return (
        <StepPage props={props} actions={[{ label: t.chooseModels, primary: true, onPress: props.onInstalled }]}>
          <SettingsGroup title={t.phaseTwo}>
            <RowGroup>
              <SettingRow label={t.installedTitle} detail={t.installedLine(result?.packages?.length ?? 0, result?.download_bytes ?? 0)} />
            </RowGroup>
          </SettingsGroup>
          <DefaultRow props={props} />
          <Body>{t.installedNote}</Body>
        </StepPage>
      );
    }
    return (
      <StepPage props={props} title={end === "canceled" ? t.installCanceled : t.installFailed} actions={[{ label: t.tryAgain, primary: true, onPress: props.onDone }, leave]}>
        <Body>{end === "canceled" ? t.installCanceledLine : (asked.operation?.error?.message ?? t.installFailed)}</Body>
      </StepPage>
    );
  }
  const shown = askedPage(props, t, () => props.onPlan("whole"));
  if (shown !== null) return <StepPage props={props} title={shown.title} actions={shown.actions}><Body>{shown.lines.join(" ")}</Body></StepPage>;

  const sections = [...new Set(form.switches.map((one) => one.path[0]!))];
  const current = plan.state === "planned" && plan.stage === "whole" && plan.draft === draft ? plan.plan : null;
  // This Host's Setup installs nothing (it runs from source); a plan refused otherwise, read again.
  const unavailable = !form.installs;
  const nothing = current !== null && (current.holds || current.local_inference_packages === 0);
  const refused = !unavailable && plan.state === "refused" && plan.stage === "whole";
  const onward: ButtonProps =
    unavailable || nothing
      ? { label: t.continue, primary: true, onPress: () => props.onAdvance("models") }
      : refused
        ? { label: t.tryAgain, primary: true, onPress: () => props.onPlan("whole") }
        : { label: t.continue, primary: true, disabled: current === null || blocked(current, t) !== null, busy: current === null ? t.recalculating : null, onPress: props.onInstall };
  return (
    <StepPage props={props} actions={[onward, leave]}>
      {sections.map((section) => (
        <SettingsGroup key={section} title={named(form.sections.find((one) => one.section === section)?.shown, language, form.sections.find((one) => one.section === section)?.title ?? section)}>
          <RowGroup>
            {form.switches
              .filter((one) => one.path[0] === section)
              .map((one) => (
                <Toggle
                  key={keyOf(one.path)}
                  inset
                  label={named(one.shown, language, one.description ?? one.path.join("."))}
                  note={one.local.length > 0 ? t.runsOn(host) : (localized(one.shown.purpose, language) ?? one.description ?? undefined)}
                  value={shownValue(draft, form, one.path) === true}
                  onChange={(value) => props.onSet(one.path, value)}
                />
              ))}
          </RowGroup>
        </SettingsGroup>
      ))}
      {unavailable ? null : (
        <SettingsGroup title={t.phaseTwo}>
          <RowGroup>
            <SettingRow
              label={t.localPackages}
              detail={
                current === null
                  ? plan.state === "refused"
                    ? t.planRefused(plan.message)
                    : t.recalculating
                  : current.local_inference_packages === 0
                    ? t.localNone
                    : current.local_inference_exact
                      ? t.localExact(current.local_inference_packages, current.local_inference_up_to_bytes, current.needs_bytes)
                      : t.localUpTo(current.local_inference_packages, current.local_inference_up_to_bytes)
              }
            />
          </RowGroup>
        </SettingsGroup>
      )}
      {current !== null && blocked(current, t) !== null ? <Notice>{blocked(current, t)!}</Notice> : null}
      <Body>{t.capabilitiesNote}</Body>
    </StepPage>
  );
}

/** A model setting's value as a row says it. */
function modelValue(model: TaskModel | AskedSetting | ServerSetting, draft: Draft, form: SetupForm, t: ReturnType<typeof useText>["guided"]): string {
  if (model.kind === "llm" || model.kind === "embedding") {
    const provider = String(shownValue(draft, form, [...model.path, "provider"]) ?? model.provider);
    const title = model.providers.find((one) => one.name === provider)?.title ?? provider;
    return `${title} · ${String(shownValue(draft, form, [...model.path, "model"]) ?? model.model)}`;
  }
  const value = shownValue(draft, form, model.path);
  if (model.kind === "setting") return typeof value === "string" ? value : (model.default ?? "");
  return t.ownServer(typeof value === "string" ? value : null);
}

/** 04 Models: the models of the parts selected and the capabilities on, by part; each chosen on its
 * own view; then the draft saved. */
function ModelsStep({ props, form, draft }: { readonly props: GuidedStepsProps; readonly form: SetupForm; readonly draft: Draft }) {
  const t = useText().guided;
  const { language } = useLanguage();
  const [open, setOpen] = useState<string | null>(null);
  const { asked, review } = props.editor;
  const leave: ButtonProps = { label: t.leave, onPress: props.onLeave };
  const valueOf = (path: Path) => shownValue(draft, form, path);
  const label = (model: TaskModel | AskedSetting | ServerSetting) => named(model.shown, language, t.roles[model.kind] ?? model.kind);

  if (asked.step === "sending" || (asked.step === "accepted" && asked.change === "save") || review.state === "checking") {
    return (
      <StepPage props={props} title={t.saving} actions={[leave]}>
        <ActivityIndicator color={colors.progress} accessibilityLabel={t.saving} />
        <Body>{t.savingLine}</Body>
      </StepPage>
    );
  }
  if (asked.step === "ended" && asked.change === "save") {
    if (endedAs(asked) === "succeeded") return <StepPage props={props} title={t.saving} actions={[leave]}><ActivityIndicator color={colors.progress} /></StepPage>;
    return (
      <StepPage props={props} title={t.saveRefused} actions={[{ label: t.tryAgain, primary: true, onPress: props.onDone }, leave]}>
        <Body>{asked.operation?.error?.message ?? t.saveRefused}</Body>
      </StepPage>
    );
  }
  const shown = askedPage(props, t, props.onSave);
  if (shown !== null) return <StepPage props={props} title={shown.title} actions={shown.actions}><Body>{shown.lines.join(" ")}</Body></StepPage>;

  const model = open === null ? null : (form.models.find((one) => keyOf(one.path) === open) ?? null);
  if (model !== null) {
    return (
      <StepPage props={props} inner={label(model)} actions={[{ label: t.continue, primary: true, onPress: () => setOpen(null) }]}>
        {model.kind === "setting" ? (
          <AskedEditor setting={model} value={valueOf(model.path)} onSet={(value) => props.onSet(model.path, value)} />
        ) : model.kind === "server" ? (
          <ServerEditor setting={model} value={valueOf(model.path)} keyValue={valueOf(model.key_path)} onSet={props.onSet} />
        ) : (
          <TaskModelEditor model={model} valueOf={valueOf} onSet={props.onSet} />
        )}
      </StepPage>
    );
  }

  const grouped = new Map<string, { readonly title: string; readonly models: (TaskModel | AskedSetting | ServerSetting)[] }>();
  for (const one of form.models) {
    const part = partOf(form.parts, one.path);
    const key = part?.location ?? one.path[0]!;
    const title = part === null ? one.path[0]! : named(part.shown, language, part.title);
    if (!grouped.has(key)) grouped.set(key, { title, models: [] });
    grouped.get(key)!.models.push(one);
  }
  const refused = review.state === "refused" ? review.message : null;
  return (
    <StepPage props={props} actions={[{ label: t.continue, primary: true, onPress: () => (empty(draft) ? props.onAdvance("credentials") : props.onSave()) }, leave]}>
      {[...grouped.entries()].map(([key, group]) => (
        <SettingsGroup key={key} title={group.title}>
          <RowGroup>
            {group.models.map((one) => (
              <SettingRow key={keyOf(one.path)} label={label(one)} detail={modelValue(one, draft, form, t)} onPress={() => setOpen(keyOf(one.path))} />
            ))}
          </RowGroup>
        </SettingsGroup>
      ))}
      {refused !== null ? <Notice>{`${t.saveRefused}: ${refused}`}</Notice> : null}
      <Body>{t.modelsNote}</Body>
    </StepPage>
  );
}

export function GuidedSteps(props: GuidedStepsProps) {
  const t = useText().guided;
  const { editor } = props;
  const read = editor.form;
  if (read.state === "failed") {
    return (
      <StepPage props={props} title={t.readFailed} actions={[{ label: t.tryAgain, primary: true, onPress: props.onRead }, { label: t.leave, onPress: props.onLeave }]}>
        <Body>{read.message}</Body>
      </StepPage>
    );
  }
  if (read.state === "reading" || editor.draft === null) {
    return (
      <StepPage props={props} actions={[{ label: t.leave, onPress: props.onLeave }]}>
        <ActivityIndicator color={colors.progress} accessibilityLabel={t.reading} />
        <Body>{t.reading}</Body>
      </StepPage>
    );
  }
  const { form } = read;
  const draft = editor.draft;
  if (props.stage === "parts") return <PartsStep props={props} form={form} draft={draft} />;
  if (props.stage === "install") return <InstallStep props={props} form={form} />;
  if (props.stage === "capabilities") return <CapabilitiesStep props={props} form={form} draft={draft} />;
  return <ModelsStep props={props} form={form} draft={draft} />;
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
});
