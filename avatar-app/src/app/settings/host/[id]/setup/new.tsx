/**
 * A configuration set up on a saved Host from the App, step by step: created (no `bundle`), or
 * a Setup under way of `bundle` taken up where it stands (one begun for it where none is kept).
 * Its five steps are its own pages here: its parts, their installation, its capabilities and the
 * local inference they need, its models (over the bundle's form and the draft this device keeps:
 * `SetupEditor`), and its credentials (the sign-in that fills them read here, as the sign-in page
 * reads it). Then its check, its enabling, the Host's restart where it needs one (a page of its
 * own, returning here), and the Avatar's start, confirmed once. A step moves on only once what it
 * asked of the Host ended as it should; what it asked and left is taken up again when the page is
 * shown again, never asked anew.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { BundleSetupScreen } from "../../../../../screens/settings/hosts/host/setup/first/BundleSetupScreen";
import { CredentialsStep } from "../../../../../screens/settings/hosts/host/setup/first/CredentialsStep";
import { GuidedSteps, type GuidedStage } from "../../../../../screens/settings/hosts/host/setup/first/GuidedSteps";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import type { CheckItem } from "../../../../../protocol";
import { endedAs, useServices, useSnapshot } from "../../../../../services/react";
import { credentialSignIn, type CredentialSignInState } from "../../../../../services/hosts/host/setup/credentials/credential-sign-in";
import type { FlowStage } from "../../../../../services/hosts/host/setup/edit/drafts";
import { setupEditor, type SetupEditorState } from "../../../../../services/hosts/host/setup/edit/setup-editor";
import { bundleSetup } from "../../../../../services/hosts/host/setup/first/bundle-setup";

/** No sign-in or editor read (no bundle yet). */
const NONE_SIGN_IN = { subscribe: () => () => undefined, snapshot: (): CredentialSignInState | null => null };
const NONE_EDITOR = { subscribe: () => () => undefined, snapshot: (): SetupEditorState | null => null };

const GUIDED: readonly FlowStage[] = ["parts", "install", "capabilities", "models"];

export default function HostSetupNew() {
  const { id, bundle, from } = useLocalSearchParams<{ id: string; bundle?: string; from?: string }>();
  const managed = useManagedHost(id);
  const finished = from === "credentials" ? from : null;
  return managed.entry === null || managed.connection === null ? <HostMissing list={managed.list} /> : <Shown managed={managed} bundle={bundle || null} from={finished} />;
}

/** The step a check that needs attention is repaired at: where the form holds what it names. */
function stepOf(item: CheckItem, editor: SetupEditorState | null): FlowStage {
  // A part the configuration selects not installed is the parts' install; what a part loaded
  // still lacks, the packages its capabilities' local inference needs among it, the whole's.
  if (item.remedy === "install") return item.scope === "configuration" ? "install" : "capabilities";
  if (item.remedy === "credentials") return "credentials";
  const form = editor?.form.state === "read" ? editor.form.form : null;
  const at = item.locations[0] ?? item.part ?? "";
  const under = (path: readonly string[]) => at === path.join(".") || at.startsWith(`${path.join(".")}.`);
  if (form?.switches.some((one) => under(one.path)) === true) return "capabilities";
  if (form?.models.some((one) => under(one.path)) === true) return "models";
  return "parts";
}

function Shown({ managed, bundle, from }: { readonly managed: ReturnType<typeof useManagedHost>; readonly bundle: string | null; readonly from: "credentials" | null }) {
  const entry = managed.entry!;
  const services = useServices();
  const navigate = useNavigate();
  const now = useNow();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const setup = useMemo(() => bundleSetup(entry, bundle, services), [entry.id, entry.credential.generation, bundle, services]);
  const state = useSnapshot(setup);
  // A Setup kept goes on where it stands, moved past the step its other page finished (`from`).
  useEffect(() => {
    setup.open(from);
    return () => setup.leave();
  }, [setup, from]);
  const name = state.flow?.bundle ?? (state.creation.state === "created" ? state.creation.name : null);
  const stage = state.flow?.stage ?? null;

  // Its form and draft, for its steps, and for repairing a check that needs attention.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const editor = useMemo(() => (name === null ? null : setupEditor(entry, name, services)), [entry.id, entry.credential.generation, name, services]);
  const edited = useSnapshot(editor ?? NONE_EDITOR);
  const needsForm = stage !== null && (GUIDED.includes(stage) || (stage === "check" && state.check?.state === "refused"));
  useEffect(() => {
    if (editor === null || !needsForm) return;
    editor.open();
    return () => editor.leave();
  }, [editor, needsForm]);

  // The sign-in its credentials step offers, the method the bundle's credentials name.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const signIn = useMemo(() => (name === null ? null : credentialSignIn(entry, name, null, services)), [entry.id, entry.credential.generation, name, services]);
  const signInState = useSnapshot(signIn ?? NONE_SIGN_IN);
  const atCredentials = stage === "credentials";
  useEffect(() => {
    if (signIn === null || !atCredentials) return;
    signIn.open();
    return () => signIn.leave();
  }, [signIn, atCredentials]);

  // What installing needs, read for the draft as it is at the install and capabilities steps
  // (the second stage recalculated as the capabilities change, a refusal too); once at a time.
  const draft = edited?.draft ?? null;
  const plan = edited?.plan ?? null;
  const asked = edited?.asked ?? null;
  const planStage = stage === "install" ? "parts" : stage === "capabilities" ? "whole" : null;
  useEffect(() => {
    if (editor === null || planStage === null || draft === null || asked === null || plan === null) return;
    if (asked.step !== "idle") return;
    if (plan.state === "planning") return;
    if (plan.state !== "none" && plan.stage === planStage && plan.draft === draft) return;
    void editor.plan(planStage);
  }, [editor, planStage, draft, asked, plan]);

  // On from a step once what it asked ended is let go and the form read again, never before:
  // still held, its step says so (read back from there, then let go again); let go and the form
  // not read, its step offers reading it, and goes on once it is read.
  const [onward, setOnward] = useState<{ readonly from: FlowStage; readonly next: FlowStage } | null>(null);
  const goOn = (from: FlowStage, next: FlowStage) => (finished: boolean) => {
    if (finished) return void setup.advance(next);
    if (editor?.snapshot().asked.step === "idle") setOnward({ from, next });
  };
  const reloading = onward !== null && onward.from === stage;
  useEffect(() => {
    if (!reloading || onward === null || edited === null || edited.form.state !== "read" || edited.asked.step !== "idle") return;
    void setup.advance(onward.next).then((kept) => kept && setOnward(null));
  }, [reloading, onward, edited, setup]);

  // The parts installed: on to the capabilities, once the end shown is let go.
  const installed = asked !== null && asked.step === "ended" && asked.change === "install" && endedAs(asked) === "succeeded";
  useEffect(() => {
    if (editor === null || stage !== "install" || !installed) return;
    void editor.done().then(goOn("install", "capabilities"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- goOn reads the editor and setup named here
  }, [editor, setup, stage, installed]);

  // Saved as reviewed and read again: the sources chosen on to the install, the models on to the
  // credentials.
  const saved = asked !== null && asked.step === "ended" && asked.change === "save" && endedAs(asked) === "succeeded";
  useEffect(() => {
    if (editor === null || (stage !== "parts" && stage !== "models") || !saved) return;
    void editor.done().then(goOn(stage, stage === "parts" ? "install" : "credentials"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- goOn reads the editor and setup named here
  }, [editor, setup, stage, saved]);

  // Back from the credentials page, where the person asked to check the settings: checked at once,
  // as asked there (the sign-in returns to the credentials step instead, nothing checked).
  const checked = useRef(false);
  useEffect(() => {
    if (from !== "credentials" || checked.current || stage !== "check" || state.asked.step !== "idle" || state.check !== null || state.flow?.checked !== null) return;
    checked.current = true;
    void setup.check();
  }, [from, stage, state.asked.step, state.check, state.flow, setup]);

  // To the sign-in page, returning here (`start`: what connecting does said first); its method
  // not read yet, the credentials page, which lists it.
  const toSignIn = (start: boolean) => {
    if (name === null) return;
    const method = signIn?.method ?? "";
    navigate.replace(method === "" ? paths.hostSetupCredentials(entry.id, name, true) : paths.hostSetupSignIn(entry.id, name, method, true, start));
  };
  const leave = () => navigate.replace(paths.hostSetup(entry.id));
  const page = { entry, connection: managed.connection!, now, client: services.client, problem: managed.problem, onRetry: managed.retry, onDevicesAndAccess: () => void services.localHost.devicesAndAccess() };

  const renderStep = (at: FlowStage) => {
    if (name === null) return null;
    if (at === "credentials") {
      return (
        <CredentialsStep
          {...page}
          bundle={name}
          signIn={signInState}
          onConnect={() => toSignIn(true)}
          onChangeProject={() => toSignIn(true)}
          onReviewSignIn={() => toSignIn(false)}
          onReadAgain={() => signIn?.open()}
          onCredentials={() => navigate.replace(paths.hostSetupCredentials(entry.id, name, true))}
          onCheck={() => void setup.check()}
          onBackToModels={() => void setup.advance("models")}
          onReconnect={() => services.connections.of(entry.id).refresh()}
          onCheckHost={() => navigate.go(paths.hostConnection(entry.id))}
          onLeave={leave}
        />
      );
    }
    if (editor === null || edited === null) return null;
    return (
      <GuidedSteps
        {...page}
        bundle={name}
        stage={at as GuidedStage}
        editor={edited}
        onChoose={(section, chosen) => editor.choose(section, chosen)}
        onDecideProfile={(section, keep) => editor.decideProfile(section, keep)}
        onDecide={(path, keep) => editor.decide(path, keep)}
        onRevertSection={(section) => editor.revertSection(section)}
        onSet={(path, value) => editor.set(path, value)}
        onRead={() => void editor.read()}
        reloading={reloading}
        onPlan={(planned) => void editor.plan(planned)}
        onInstall={() => void editor.install()}
        onCancel={() => void editor.cancel()}
        onCheckAsked={() => void editor.checkAsked()}
        onDone={() => void editor.done()}
        onInstalled={() => void editor.done().then(goOn("capabilities", "models"))}
        onReview={() => void editor.check()}
        onSave={(options) => void editor.save(options)}
        onAdvance={(next) => void setup.advance(next)}
        onLeave={leave}
      />
    );
  };

  return (
    <BundleSetupScreen
      {...page}
      state={state}
      onCreate={(created, avatarId) => void setup.create(created, avatarId)}
      onRecheck={() => void setup.recheck()}
      onEdit={(saved) => navigate.go(paths.hostSetupEdit(entry.id, saved))}
      renderStep={renderStep}
      onRemedy={(item) => void setup.advance(stepOf(item, edited))}
      onAdvance={(next) => void setup.advance(next)}
      onCheck={() => void setup.check()}
      onCheckAsked={() => void setup.checkAsked()}
      onStopCheck={() => void setup.stopCheck()}
      onReadAgain={() => void setup.readAgain()}
      onNotNow={() => setup.notNow()}
      onNewCheck={() => void setup.newCheck()}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      onEnable={() => void setup.enable()}
      onSaveRefusal={() => void setup.saveRefusal()}
      onKeepDefault={() => void setup.keepDefault().then((kept) => kept && navigate.replace(paths.hostSetup(entry.id)))}
      onReopen={() => setup.open(from)}
      onReadDefault={() => void setup.readDefault()}
      onStopEnable={() => void setup.stopEnable()}
      onSaveEnabled={() => void setup.saveEnabled()}
      onContinueEnabled={() => void setup.continueEnabled()}
      onRecover={() => void setup.recover()}
      onKeepMoved={() => void setup.keepMoved().then((kept) => kept && navigate.replace(paths.hostSetup(entry.id)))}
      onReviewCheck={() => void setup.reviewCheck()}
      onReviewEnable={() => setup.reviewEnable()}
      onReviewCreate={() => setup.reviewCreate()}
      canDrop={setup.canFinish()}
      onReadRestart={() => void setup.readRestart()}
      onRestart={() => name !== null && navigate.replace(paths.hostRestart(entry.id, name))}
      onReadBeforeStart={() => void setup.readBeforeStart()}
      onStartAvatar={() => void setup.start()}
      onStopStart={() => void setup.stopStart()}
      onStartShown={() => void setup.startShown()}
      onOpenAvatar={() => void setup.finish().then(() => navigate.replace(paths.hostAvatar(entry.id)))}
      onFinishStarted={() => void setup.finishStarted()}
      onDrop={() =>
        setup.finish().then((done) => {
          if (done) navigate.replace(paths.hostSetup(entry.id));
          return done;
        })
      }
      onBack={leave}
    />
  );
}
