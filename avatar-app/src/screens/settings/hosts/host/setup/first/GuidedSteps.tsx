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

import { Body, ButtonRow, Notice, PageHeading, ProgressBar, Stack } from "../../../../../../components/content/blocks";
import { Button, Toggle, type ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { localized, useLanguage, useText } from "../../../../../../i18n";
import type { AskedSetting, FormPart, InstallPlan, ServerSetting, SetupForm, Shown, TaskModel } from "../../../../../../protocol";
import type { Draft, DraftProfile } from "../../../../../../services/hosts/host/setup/edit/draft";
import type { FlowStage } from "../../../../../../services/hosts/host/setup/edit/drafts";
import type { Path } from "../../../../../../services/hosts/host/setup/edit/form-model";
import type { InstallStage, SetupEditorState } from "../../../../../../services/hosts/host/setup/edit/setup-editor";
import { changedIn, empty, endedAs, keyOf, replacing, shownValue, switching } from "../../../../../../services/react";
import { colors, space } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import { trackedActivity, type HostPageProps } from "../../page";
import { AskedEditor, ProfilesEditor, ServerEditor, TaskModelEditor, useShownForm, type PickSource } from "../edit/fields";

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
  /** Decide a setting a newer reading left to decide: the draft's, or the file's. */
  readonly onDecide: (path: Path, keep: "mine" | "theirs") => void;
  /** Undo the draft's changes to a section, to choose its source again. */
  readonly onRevertSection: (section: string) => void;
  readonly onSet: (path: Path, value: unknown) => void;
  /** Read the form again (it could not be read). */
  readonly onRead: () => void;
  /** What this step saved or installed was let go, the form being read again before it goes on
   * (ProfileReload): its choices kept, nothing edited until it is read. */
  readonly reloading: boolean;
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
  /** Check the draft as a save would be, nothing saved: what it removes and reaches, reviewed. */
  readonly onReview: () => void;
  /** Save the draft as its check answered it; `replacing`: what a source chosen removes from the
   * bundle confirmed for this draft. */
  readonly onSave: (options: { readonly replacing: boolean }) => void;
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
      <Stack>
        <PageHeading title={title ?? t.stepTitle(n, name)} lead={t.stepOf(n, STEP_COUNT, bundle)} activity={trackedActivity(props.editor.asked)} />
        {props.editor.kept === "unwritable" ? <Notice>{t.notKept}</Notice> : null}
        {children}
      </Stack>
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

/** An installation under way, as the Host reports it: its phase, then the bytes of what it fetches
 * or the packages it has installed, and the item it is at; a count and bar only where the Host
 * gives a total. */
function Installing({ props, note }: { readonly props: GuidedStepsProps; readonly note: string }) {
  const t = useText().guided;
  const asked = props.editor.asked;
  const operation = asked.step === "accepted" ? asked.operation : null;
  const progress = operation?.progress ?? null;
  const counted = progress !== null && progress.total !== null && progress.total > 0;
  const packages = progress?.unit === "packages";
  const shown = counted ? (packages ? t.packagesInstalled(progress.completed, progress.total!) : t.progressOf(progress.completed, progress.total!)) : null;
  return (
    <View style={styles.stack}>
      <RowGroup>
        <SettingRow label={t.phase} detail={operation === null ? t.phases.queued! : (t.phases[operation.phase] ?? operation.phase)} />
        {shown !== null ? <SettingRow label={packages ? t.installedPackages : t.totalProgress} detail={shown} /> : null}
        {progress?.item ? <SettingRow label={packages ? t.currentPackage : t.currentDownload} detail={progress.item} /> : null}
      </RowGroup>
      {counted ? <ProgressBar completed={progress.completed} total={progress.total!} label={packages ? t.installedPackages : t.totalProgress} /> : <ActivityIndicator color={colors.progress} accessibilityLabel={t.phase} />}
      <Body>{note}</Body>
    </View>
  );
}

/** What was asked of the Host and is not under way, as it stands: read back, refused, or not known;
 * null where nothing asked needs showing. */
function askedPage(
  props: GuidedStepsProps,
  t: ReturnType<typeof useText>["guided"],
  retry: () => void,
): { readonly lines: readonly string[]; readonly actions: readonly ButtonProps[]; readonly title: string; readonly rows?: readonly (readonly [string, string])[] } | null {
  const asked = props.editor.asked;
  const leave: ButtonProps = { label: t.leave, onPress: props.onLeave };
  const install = asked.step !== "idle" && asked.change === "install";
  if (asked.step === "storage") {
    // Not read as done on the Host (its record not read, or it ended otherwise, or how is not
    // known): nothing said of it but that; read again.
    if (asked.change === null || asked.ended !== "succeeded") return { title: t.notFinished, lines: [t.notFinishedLine], actions: [{ label: t.readAgain, primary: true, onPress: props.onCheckAsked }, leave] };
    // Done on the Host as it said, its request not cleared here (ProfileHold): read back, then
    // cleared and the form read again; this step kept until they match.
    const title = install ? t.partsInstalled : props.stage === "parts" ? t.sourceSaved : t.settingsSaved;
    const rows: (readonly [string, string])[] = [
      [props.entry.name, install ? t.installedNoAgain : t.savedNoAgain],
      [t.onThisDevice, t.requestNotCleared],
      [t.savedSettings, t.waitingReadBack],
    ];
    return { title, rows, lines: [t.holdNote], actions: [{ label: t.retryCleanup, primary: true, onPress: props.onCheckAsked }, { label: t.leaveForNow, onPress: props.onLeave }] };
  }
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

/** What was asked, as `askedPage` says it stands: its rows where it has them, then its lines. */
function AskedPage({ props, shown }: { readonly props: GuidedStepsProps; readonly shown: NonNullable<ReturnType<typeof askedPage>> }) {
  return (
    <StepPage props={props} title={shown.title} actions={shown.actions}>
      {shown.rows === undefined ? null : (
        <RowGroup>
          {shown.rows.map(([label, value]) => (
            <SettingRow key={label} label={label} detail={value} />
          ))}
        </RowGroup>
      )}
      <Body>{shown.lines.join(" ")}</Body>
    </StepPage>
  );
}

/** A section as its module names it, else its schema's title. */
function sectionName(form: SetupForm, section: string, language: Parameters<typeof localized>[1]): string {
  const found = form.sections.find((one) => one.section === section);
  return named(found?.shown, language, found?.title ?? section);
}

/** Where a section is read from, as a person reads it: a profile's name, or the bundle itself. */
function sourceName(file: string, t: ReturnType<typeof useText>["guided"]): string {
  return file.startsWith("profiles/") ? file.replace(/^profiles\//, "") : t.directSettings;
}

/** A save of the draft under way, its end shown, or what was asked not known: as the Host answers
 * it; null where nothing of a save is asked. */
function saveProgress(props: GuidedStepsProps, t: ReturnType<typeof useText>["guided"]): React.ReactNode | null {
  const { asked, review } = props.editor;
  const leave: ButtonProps = { label: t.leave, onPress: props.onLeave };
  if (asked.step === "sending" || (asked.step === "accepted" && asked.change === "save") || review.state === "checking") {
    return (
      <StepPage props={props} title={review.state === "checking" ? t.checkingChange : t.saving} actions={[leave]}>
        <ActivityIndicator color={colors.progress} accessibilityLabel={t.saving} />
        <Body>{review.state === "checking" ? t.checkingChangeLine : t.savingLine}</Body>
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
  const shown = askedPage(props, t, props.onReview);
  if (shown !== null) return <AskedPage props={props} shown={shown} />;
  return null;
}

/** A save of the draft as its check answered it (ESwitch): each source chosen, from where to where
 * and what that does, the lines it removes or replaces in each file as written (comments among
 * them, credentials masked), whom it reaches; what a source removes from the bundle confirmed for
 * this very draft (a draft changed since is checked again), as the editor confirms it. */
function SaveReview({ props, form, onBack }: { readonly props: GuidedStepsProps; readonly form: SetupForm; readonly onBack: () => void }) {
  const t = useText().guided;
  const e = useText().editing;
  const { language } = useLanguage();
  const [confirmedFor, setConfirmedFor] = useState<Draft | null>(null);
  const review = props.editor.review;
  const back: ButtonProps = { label: t.backToStep, onPress: onBack };
  if (review.state === "refused") {
    return (
      <StepPage props={props} title={t.saveRefused} actions={[{ ...back, primary: true }, { label: t.leave, onPress: props.onLeave }]}>
        <Notice>{review.message}</Notice>
      </StepPage>
    );
  }
  if (review.state !== "checked") return null;
  const draft = review.draft;
  const replaced = draft.profiles.filter((profile) => replacing(draft, profile));
  const confirmed = confirmedFor === draft;
  const titleOf = (section: string) => named(form.sections.find((one) => one.section === section)?.shown, language, form.sections.find((one) => one.section === section)?.title ?? section);
  const impact = (profile: DraftProfile) => {
    const shared = profile.name === null ? [] : (form.profiles.find((one) => one.name === `profiles/${profile.name}`)?.bundles ?? []).filter((name) => name !== props.bundle);
    return [replacing(draft, profile) ? t.stopsDirect(props.bundle) : null, profile.name === null ? t.readFromBundle : null, shared.length > 0 ? t.alreadyUsedBy(shared) : null].filter((line): line is string => line !== null).join(" ");
  };
  const removed = review.review.files.filter((file) => file.removed.length > 0);
  return (
    <StepPage props={props} title={t.reviewTitle} actions={[{ label: t.saveAndContinue, primary: true, disabled: replaced.length > 0 && !confirmed, onPress: () => props.onSave({ replacing: confirmed }) }, back]}>
      {draft.profiles.map((profile) => (
        <SettingsGroup key={profile.section} title={titleOf(profile.section)}>
          <RowGroup>
            <SettingRow label={t.currentSource} detail={sourceName(profile.base, t)} />
            <SettingRow label={t.newSource} detail={profile.name === null ? t.directSettings : profile.name} />
            <SettingRow label={t.impact} detail={impact(profile)} />
          </RowGroup>
        </SettingsGroup>
      ))}
      {removed.map((file) => (
        <SettingsGroup key={file.name} title={t.removedIn(file.name)}>
          <RowGroup>
            <InfoRow label={e.replacingLines(file.removed[0]!.line, file.removed[file.removed.length - 1]!.line)} value="" code={file.removed.map((line) => `${line.line}  ${line.text}`).join("\n")} />
          </RowGroup>
        </SettingsGroup>
      ))}
      {replaced.length > 0 ? (
        <SettingsGroup title={e.replacingTitle}>
          <Body>{t.removedNote}</Body>
          <Toggle label={e.replacingConfirm} value={confirmed} onChange={(on) => setConfirmedFor(on ? draft : null)} />
        </SettingsGroup>
      ) : null}
      {review.review.reaches.length > 1 ? <Body>{t.reaches(review.review.reaches)}</Body> : null}
    </StepPage>
  );
}

/** What a newer reading left to decide: each setting and each source the draft changed that the
 * file changed too, kept as the draft has it or as saved, each on its own. */
function Conflicts({ props, draft }: { readonly props: GuidedStepsProps; readonly draft: Draft }) {
  const t = useText().guided;
  const e = useText().editing;
  if (draft.conflicts.length === 0 && draft.profileConflicts.length === 0) return null;
  return (
    <SettingsGroup title={t.conflictsTitle(props.entry.name)}>
      <Notice>{t.conflicts}</Notice>
      {draft.profileConflicts.map((conflict) => (
        <View key={conflict.section} style={styles.stack}>
          <RowGroup>
            <SettingRow label={t.yourChoice} detail={conflict.mine.name ?? t.directSettings} />
            <SettingRow label={t.savedOn(props.entry.name)} detail={sourceName(conflict.theirs, t)} />
          </RowGroup>
          {changedIn(draft, conflict.section) ? <Notice>{e.switchBlocked}</Notice> : null}
          <ButtonRow>
            <Button label={t.keepMyChoice} disabled={changedIn(draft, conflict.section)} onPress={() => props.onDecideProfile(conflict.section, "mine")} />
            <Button label={e.useSaved} onPress={() => props.onDecideProfile(conflict.section, "theirs")} />
          </ButtonRow>
        </View>
      ))}
      {draft.conflicts.map((conflict) => (
        <View key={keyOf(conflict.path)} style={styles.stack}>
          <RowGroup>
            <SettingRow label={t.yourChange(conflict.path.join("."))} detail={conflict.mine.remove ? t.removedValue : String(conflict.mine.value ?? "")} />
            <SettingRow label={t.savedOn(props.entry.name)} detail={String(conflict.theirs ?? "")} />
          </RowGroup>
          <ButtonRow>
            <Button label={e.keepMine} onPress={() => props.onDecide(conflict.path, "mine")} />
            <Button label={e.useSaved} onPress={() => props.onDecide(conflict.path, "theirs")} />
          </ButtonRow>
        </View>
      ))}
    </SettingsGroup>
  );
}

/** 01 Parts: the bundle, and where each layer's sections are written, chosen by section. */
function PartsStep({ props, form, draft, source }: { readonly props: GuidedStepsProps; readonly form: SetupForm; readonly draft: Draft; readonly source: PickSource }) {
  const text = useText();
  const t = text.guided;
  const e = text.editing;
  const { language } = useLanguage();
  const [view, setView] = useState<{ readonly layer: string } | { readonly section: string } | { readonly review: true } | null>(null);
  const titleOf = (section: string) => named(form.sections.find((one) => one.section === section)?.shown, language, form.sections.find((one) => one.section === section)?.title ?? section);
  const sourceOf = (section: string) => {
    const chosen = draft.profiles.find((one) => one.section === section);
    const file = chosen === undefined ? (form.sections.find((one) => one.section === section)?.file ?? "") : chosen.name === null ? `bundles/${props.bundle}` : `profiles/${chosen.name}`;
    return file.startsWith("bundles/") ? null : file.replace(/^profiles\//, "");
  };
  const layered = form.sections.filter((section) => section.layer !== null);
  const groups = [...new Set(layered.map((section) => section.layer!.split("/")[0]!))];
  const listed: ButtonProps = { label: t.continue, primary: true, onPress: () => setView(null) };

  // Its sources saved, or being saved, as the Host answers: then on to the install, once read again.
  const saving = saveProgress(props, t);
  if (saving !== null) return saving;
  const review = props.editor.review.state;
  if (view !== null && "review" in view && (review === "checked" || review === "refused")) return <SaveReview props={props} form={form} onBack={() => setView(null)} />;

  if (view !== null && "section" in view) {
    const section = form.sections.find((one) => one.section === view.section);
    const conflict = draft.profileConflicts.find((one) => one.section === view.section);
    // A section whose settings this Setup changed, not yet saved, takes no other source until
    // they are saved or undone; one whose source is left to decide, until that is decided.
    const changed = changedIn(draft, view.section);
    return (
      <StepPage props={props} inner={titleOf(view.section)} actions={[{ label: t.continue, primary: true, onPress: () => setView(section?.layer ? { layer: section.layer.split("/")[0]! } : null) }]}>
        <SettingsGroup title={t.chooseProfile}>
          {conflict !== undefined ? (
            <Conflicts props={props} draft={{ ...draft, conflicts: [], profileConflicts: [conflict] }} />
          ) : changed ? (
            <View style={styles.stack}>
              <Notice>{e.switchBlocked}</Notice>
              <ButtonRow>
                <Button label={t.discardSection} onPress={() => props.onRevertSection(view.section)} />
              </ButtonRow>
            </View>
          ) : (
            <RowGroup>
              <ProfilesEditor section={view.section} title={titleOf(view.section)} current={section?.file ?? ""} chosen={draft.profiles.find((one) => one.section === view.section)?.name} profiles={form.profiles} onChoose={(name) => props.onChoose(view.section, name)} source={source} />
            </RowGroup>
          )}
        </SettingsGroup>
      </StepPage>
    );
  }
  if (view !== null && "layer" in view) {
    const sections = layered.filter((section) => section.layer!.split("/")[0] === view.layer);
    return (
      <StepPage props={props} inner={t.layers[view.layer] ?? view.layer} actions={[listed]}>
        {/* Each section's source chosen in the shared picker, here; one with a source left to
            decide, or settings changed in this Setup, on a page of its own first. */}
        <RowGroup>
          {sections.map((section) =>
            draft.profileConflicts.some((one) => one.section === section.section) || changedIn(draft, section.section) ? (
              <SettingRow key={section.section} label={titleOf(section.section)} detail={sourceOf(section.section) ?? t.writtenIn(props.bundle)} onPress={() => setView({ section: section.section })} />
            ) : (
              <ProfilesEditor key={section.section} section={section.section} title={titleOf(section.section)} current={section.file} chosen={draft.profiles.find((one) => one.section === section.section)?.name} profiles={form.profiles} onChoose={(name) => props.onChoose(section.section, name)} source={source} />
            ),
          )}
        </RowGroup>
      </StepPage>
    );
  }

  const avatarId = (form.values as { readonly avatar?: { readonly id?: unknown } }).avatar?.id;
  const undecided = draft.profileConflicts.length > 0 || draft.conflicts.length > 0;
  // A source chosen is checked, its removal confirmed and saved, then read again, before the
  // install: what the next steps show and change is then where it is read from.
  const onward = () => {
    if (draft.profiles.length === 0) return props.onAdvance("install");
    props.onReview();
    setView({ review: true });
  };
  return (
    <StepPage props={props} actions={[{ label: draft.profiles.length > 0 ? t.reviewSources : t.continueToInstall, primary: true, disabled: undecided, onPress: onward }, { label: t.backToSetup, onPress: props.onLeave }]}>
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
      <Conflicts props={props} draft={draft} />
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
  if (shown !== null) return <AskedPage props={props} shown={shown} />;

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
function CapabilitiesStep({ props, form, draft, source }: { readonly props: GuidedStepsProps; readonly form: SetupForm; readonly draft: Draft; readonly source: PickSource }) {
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
  if (shown !== null) return <AskedPage props={props} shown={shown} />;

  const sections = [...new Set(form.switches.map((one) => one.path[0]!))];
  // A section whose new source is not saved yet is not edited here: said so, its switches shown
  // as they stand and not changed (nothing changed would be kept).
  const pending = sections.filter((section) => switching(draft, section) !== null);
  const deciding = draft.conflicts.length > 0 || draft.profileConflicts.length > 0;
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
  // What a newer reading left to decide is decided before going on; a source not saved is saved
  // or undone on 01 Parts, reached from here.
  const back: ButtonProps[] = pending.length > 0 ? [{ label: t.backToParts, onPress: () => props.onAdvance("parts") }] : [];
  return (
    <StepPage props={props} actions={[{ ...onward, disabled: onward.disabled === true || deciding }, ...back, leave]}>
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
                  disabled={pending.includes(one.path[0]!) || source.state !== "read"}
                  onChange={(value) => props.onSet(one.path, value)}
                />
              ))}
          </RowGroup>
        </SettingsGroup>
      ))}
      {pending.length > 0 ? <Notice>{t.sourcePending(pending.map((section) => sectionName(form, section, language)).join(", "))}</Notice> : null}
      {deciding ? <Notice>{t.deciding}</Notice> : null}
      <Conflicts props={props} draft={draft} />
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
function ModelsStep({ props, form, draft, source }: { readonly props: GuidedStepsProps; readonly form: SetupForm; readonly draft: Draft; readonly source: PickSource }) {
  const t = useText().guided;
  const { language } = useLanguage();
  const [reviewing, setReviewing] = useState(false);
  const leave: ButtonProps = { label: t.leave, onPress: props.onLeave };
  const valueOf = (path: Path) => shownValue(draft, form, path);
  const label = (model: TaskModel | AskedSetting | ServerSetting) => named(model.shown, language, t.roles[model.kind] ?? model.kind);

  // Saved as its check answered it, reviewed first, as the Host answers: then on, once read again.
  const saving = saveProgress(props, t);
  if (saving !== null) return saving;
  const review = props.editor.review.state;
  if (reviewing && (review === "checked" || review === "refused")) return <SaveReview props={props} form={form} onBack={() => setReviewing(false)} />;

  // Every choice in the shared picker, on this step (a server of one's own, a model of one's own
  // typed in its edit panel there); a part's only model as two rows, its provider and its model.

  const grouped = new Map<string, { readonly title: string; readonly models: (TaskModel | AskedSetting | ServerSetting)[] }>();
  for (const one of form.models) {
    const part = partOf(form.parts, one.path);
    const key = part?.location ?? one.path[0]!;
    const title = part === null ? one.path[0]! : named(part.shown, language, part.title);
    if (!grouped.has(key)) grouped.set(key, { title, models: [] });
    grouped.get(key)!.models.push(one);
  }
  // A section whose new source is not saved yet is not edited here (nothing changed would be
  // kept): said so, its rows shown and not opened.
  const pending = [...new Set(form.models.map((one) => one.path[0]!).filter((section) => switching(draft, section) !== null))];
  const deciding = draft.conflicts.length > 0 || draft.profileConflicts.length > 0;
  const onward = () => {
    if (empty(draft)) return props.onAdvance("credentials");
    props.onReview();
    setReviewing(true);
  };
  const back: ButtonProps[] = pending.length > 0 ? [{ label: t.backToParts, onPress: () => props.onAdvance("parts") }] : [];
  return (
    <StepPage props={props} actions={[{ label: t.continue, primary: true, disabled: deciding, onPress: onward }, ...back, leave]}>
      {[...grouped.entries()].map(([key, group]) => (
        <SettingsGroup key={key} title={group.title}>
          <RowGroup>
            {group.models.flatMap((one) => {
              const at = keyOf(one.path);
              // Its section's new source not saved yet: shown, not changed here.
              if (switching(draft, one.path[0]!) !== null) return [<SettingRow key={at} label={label(one)} detail={modelValue(one, draft, form, t)} />];
              if (one.kind === "setting") return [<AskedEditor key={at} setting={one} label={label(one)} value={valueOf(one.path)} onSet={(value) => props.onSet(one.path, value)} source={source} />];
              if (one.kind === "server") return [<ServerEditor key={at} setting={one} label={label(one)} value={valueOf(one.path)} keyValue={valueOf(one.key_path)} onSet={props.onSet} source={source} />];
              const alone = group.models.filter((other) => other.kind === "llm" || other.kind === "embedding").length === 1;
              return alone
                ? [<TaskModelEditor key={`${at}:provider`} model={one} valueOf={valueOf} onSet={props.onSet} part="provider" source={source} />, <TaskModelEditor key={`${at}:model`} model={one} valueOf={valueOf} onSet={props.onSet} part="model" source={source} />]
                : [<TaskModelEditor key={at} model={one} label={label(one)} valueOf={valueOf} onSet={props.onSet} source={source} />];
            })}
          </RowGroup>
        </SettingsGroup>
      ))}
      {pending.length > 0 ? <Notice>{t.sourcePending(pending.map((section) => sectionName(form, section, language)).join(", "))}</Notice> : null}
      {deciding ? <Notice>{t.deciding}</Notice> : null}
      <Conflicts props={props} draft={draft} />
      <Body>{t.modelsNote}</Body>
    </StepPage>
  );
}

export function GuidedSteps(props: GuidedStepsProps) {
  const t = useText().guided;
  const { editor } = props;
  const read = editor.form;
  // Read again, or not read now, over a form read before: its step shown as last read, each
  // picker saying the reading (nothing changed meanwhile); after a save, its own pages below.
  const shown = useShownForm(read, props.onRead);
  const held = read.state !== "read" && shown.form !== null && editor.draft !== null && !props.reloading;
  // Saved or installed and let go, its form read again before going on (ProfileReload).
  if (props.reloading && read.state !== "read") {
    return (
      <StepPage props={props} title={t.reloadTitle} actions={[{ label: t.readAgain, primary: true, disabled: read.state === "reading", onPress: props.onRead }, { label: t.backToSetup, onPress: props.onLeave }]}>
        <RowGroup>
          <SettingRow label={t.savedSettings} detail={read.state === "failed" ? t.sourceUnread : t.readingSource} />
          <SettingRow label={t.featuresAndModels} detail={t.choicesHeld} />
          <SettingRow label={t.nextStep} detail={t.afterMatch} />
        </RowGroup>
        <Body>{[t.reloadNote, ...(read.state === "failed" ? [read.message] : [])].join(" ")}</Body>
      </StepPage>
    );
  }
  if (read.state === "failed" && !held) {
    return (
      <StepPage props={props} title={t.readFailed} actions={[{ label: t.tryAgain, primary: true, onPress: props.onRead }, { label: t.leave, onPress: props.onLeave }]}>
        <Body>{read.message}</Body>
      </StepPage>
    );
  }
  if (read.state === "read" && editor.draft === null && editor.kept === "unreadable") {
    // The choices kept here not read: none shown or made over them, nothing written; read again.
    return (
      <StepPage props={props} title={t.draftUnreadableTitle} actions={[{ label: t.tryAgain, primary: true, onPress: props.onRead }, { label: t.leave, onPress: props.onLeave }]}>
        <Body>{t.draftUnreadable}</Body>
      </StepPage>
    );
  }
  if (!held && (read.state === "reading" || editor.draft === null)) {
    return (
      <StepPage props={props} actions={[{ label: t.leave, onPress: props.onLeave }]}>
        <ActivityIndicator color={colors.progress} accessibilityLabel={t.reading} />
        <Body>{t.reading}</Body>
      </StepPage>
    );
  }
  const form = shown.form!;
  const draft = editor.draft!;
  const source = shown.source;
  if (props.stage === "parts") return <PartsStep props={props} form={form} draft={draft} source={source} />;
  if (props.stage === "install") return <InstallStep props={props} form={form} />;
  if (props.stage === "capabilities") return <CapabilitiesStep props={props} form={form} draft={draft} source={source} />;
  return <ModelsStep props={props} form={form} draft={draft} source={source} />;
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
  fields: { gap: space.sm },
});
