/**
 * A first Setup's first four steps, each a page of its own (Setup · 01 Parts, 02 Install, 03
 * Capabilities, 04 Models), over a form the Host answered (recorded) and a draft: their headings
 * "Step n of 5"; the profiles by layer and section; what installing the parts needs and their
 * installation as the Host reports it; the capabilities as their modules name them, the local
 * inference they need recalculated for the choices, then installed; the models by part, as their
 * modules name them (a role where none does), then saved. Nothing advances on its own: each step
 * moves on as the person asks (`onAdvance`) or once its request ended. At the four sizes and 320
 * points at 200%, and in Chinese with no English left.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";

import { TextProvider } from "../../src/i18n";
import type { InstallPlan, OperationView, SetupForm } from "../../src/protocol";
import { GuidedSteps, type GuidedStage, type GuidedStepsProps } from "../../src/screens/settings/hosts/host/setup/first/GuidedSteps";
import { chooseProfile, newDraft, setValue, type Draft } from "../../src/services/hosts/host/setup/edit/draft";
import type { SetupEditorState } from "../../src/services/hosts/host/setup/edit/setup-editor";
import { MOBILE, NOW, connected, savedHost } from "../support/screens";
import { englishShown } from "../support/no-english";

const mockSize = { width: 1440, scale: 1 };
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }), usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined, useLocalSearchParams: () => ({ id: "host-a" }) }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/components/shell/layout", () => {
  const actual = jest.requireActual<typeof import("../../src/components/shell/layout")>("../../src/components/shell/layout");
  return { ...actual, useLayout: () => actual.layoutFor(mockSize.width, mockSize.scale) };
});

beforeEach(() => {
  mockSize.width = 1440;
  mockSize.scale = 1;
});

// As a real Host answers it, from a source checkout (whose Setup installs nothing): as an installed
// Host's, which installs, unless a test says otherwise.
const RECORDED = (JSON.parse(readFileSync(join(__dirname, "../contract/fixtures/setup-form.json"), "utf8")) as { readonly body: SetupForm }).body;
const FORM: SetupForm = { ...RECORDED, installs: true };
const entry = savedHost();
const buttons = () => screen.getAllByRole("button").map((one) => one.props.accessibilityLabel as string);
const zh = (element: ReactElement) => (
  <TextProvider language="zh-Hans" system="en">
    {element}
  </TextProvider>
);

const PLAN: InstallPlan = { holds: false, packages: 213, download_bytes: 773_000_000, local_inference_packages: 13, local_inference_up_to_bytes: 49_000_000, local_inference_exact: false, room_bytes: 8_600_000_000, needs_bytes: 3_300_000_000, machine: [], unpublished: false };

function state(change: Partial<SetupEditorState> = {}, draft: Draft = newDraft(FORM, NOW)): SetupEditorState {
  return { form: { state: "read", form: FORM, at: NOW }, draft, kept: "kept", finish: "none", review: { state: "none" }, asked: { step: "idle" }, parts: null, plan: { state: "none" }, ...change };
}

function install(state_: OperationView["state"], more: Partial<OperationView> = {}): OperationView {
  return { id: "op1", kind: "setup.install", target: { bundle: "alpha", stage: "parts" }, state: state_, phase: "downloading", progress: null, checks: null, cancellable: true, error: null, key: null, requested_by: null, created_at: "", started_at: null, ended_at: state_ === "running" ? null : "", revision: 2, result: null, ...more };
}

function steps(stage: GuidedStage, editor: SetupEditorState, more: Partial<GuidedStepsProps> = {}) {
  const props: GuidedStepsProps = {
    entry,
    connection: connected(entry),
    now: NOW,
    client: MOBILE,
    problem: null,
    onRetry: jest.fn(),
    bundle: "alpha",
    stage,
    editor,
    onChoose: jest.fn(),
    onDecideProfile: jest.fn(),
    onDecide: jest.fn(),
    onRevertSection: jest.fn(),
    onReview: jest.fn(),
    onSet: jest.fn(),
    onRead: jest.fn(),
    reloading: false,
    onPlan: jest.fn(),
    onInstall: jest.fn(),
    onCancel: jest.fn(),
    onCheckAsked: jest.fn(),
    onDone: jest.fn(),
    onInstalled: jest.fn(),
    onSave: jest.fn(),
    onAdvance: jest.fn(),
    onLeave: jest.fn(),
    ...more,
  };
  return { props, element: <GuidedSteps {...props} /> };
}

/** The form with Memory written in the bundle itself, and a draft choosing its profile instead. */
const INLINE: SetupForm = { ...FORM, sections: FORM.sections.map((one) => (one.section === "memory" ? { ...one, file: "bundles/alpha" } : one)) };
const MEMORY_PROFILE = "alpha/plugins/perception/memory/main";
const replaced = (at = NOW) => chooseProfile(newDraft(INLINE, at), INLINE, "memory", MEMORY_PROFILE, at);
const inline = (draft: Draft, change: Partial<SetupEditorState> = {}): SetupEditorState => ({ ...state(change, draft), form: { state: "read", form: INLINE, at: NOW } });
/** Its check as the Host answers it: the bundle's lines its save removes, a comment among them. */
const reviewed = (draft: Draft): SetupEditorState["review"] => ({
  state: "checked",
  draft,
  review: { bundle: "alpha", dependencies: [], unavailable: [], unread_bundles: [], reaches: ["alpha"], files: [{ name: "bundles/alpha", file: "bundles/alpha", base_revision: "r1", revision: "r2", bundles: ["alpha"], removed: [{ line: 30, text: "memory:" }, { line: 31, text: "  # Memory as Studio keeps it" }, { line: 32, text: "  plugin: default" }] }] },
});

describe("a first Setup's steps, each a page of its own", () => {
  it("33403078 review: 01 Parts reviews a source chosen before the install: what it removes from the bundle as written, comments among them, confirmed for this draft alone, then saved", async () => {
    const draft = replaced();
    const shown = steps("parts", inline(draft));
    const page = await render(shown.element);
    // Moving on reviews the change first; nothing moves on, nothing is saved.
    await fireEvent.press(screen.getByRole("button", { name: "Review source changes" }));
    expect(shown.props.onReview).toHaveBeenCalledTimes(1);
    expect(shown.props.onAdvance).not.toHaveBeenCalled();

    const checked = steps("parts", inline(draft, { review: reviewed(draft) }));
    await page.rerender(checked.element);
    expect(screen.getByRole("header", { name: "Review the change" })).toBeTruthy();
    expect(screen.getByLabelText("Current source, Direct settings in this configuration")).toBeTruthy();
    expect(screen.getByLabelText(`New source, ${MEMORY_PROFILE}`)).toBeTruthy();
    expect(screen.getByLabelText(/^Impact, alpha will stop using its direct settings\./)).toBeTruthy();
    // The lines removed as written, the comment among them, by their numbers.
    expect(screen.getByLabelText("Lines 30–32, 30  memory:\n31    # Memory as Studio keeps it\n32    plugin: default")).toBeTruthy();
    // Not saved until what it removes is confirmed, for this draft.
    const save = () => screen.getByRole("button", { name: "Save and continue" });
    expect(save().props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(save());
    expect(checked.props.onSave).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("switch", { name: "Remove these settings from the bundle" }));
    await fireEvent.press(save());
    expect(checked.props.onSave).toHaveBeenCalledWith({ replacing: true });

    // A draft changed since (checked again): the earlier confirmation does not carry over.
    const again = replaced(NOW + 1);
    await page.rerender(steps("parts", inline(again, { review: reviewed(again) })).element);
    expect(save().props.accessibilityState).toMatchObject({ disabled: true });
  });

  it("33403078 review: 01 Parts never ignores a choice it cannot take: a part changed in this Setup is undone first; a source left to decide is kept or given up here", async () => {
    // Memory's settings changed (03): its source not offered, said so, undone as asked.
    const changed = setValue(newDraft(FORM, NOW), FORM, ["memory", "init_config", "tool", "enabled"], false, NOW);
    const shown = steps("parts", state({}, changed));
    const page = await render(shown.element);
    await fireEvent.press(screen.getByLabelText(/^Plugin configuration, /));
    await fireEvent.press(screen.getByLabelText(/^Memory, /));
    expect(screen.getByText("This part has unsaved changes. Save or undo them before choosing another source for it.")).toBeTruthy();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Discard changes to this part" }));
    expect(shown.props.onRevertSection).toHaveBeenCalledWith("memory");

    // A newer reading left the source chosen to decide: kept as chosen, or as saved, here.
    const mine = replaced().profiles[0]!;
    const conflicted: Draft = { ...newDraft(INLINE, NOW), profileConflicts: [{ section: "memory", mine, theirs: "profiles/alpha/plugins/perception/memory/other" }] };
    const deciding = steps("parts", inline(conflicted));
    await page.rerender(deciding.element);
    // On the part's own view, and on the step's: decided there, nothing else chosen meanwhile.
    for (const where of ["part", "step"]) {
      expect(screen.queryAllByRole("radio")).toHaveLength(0);
      expect(screen.getByLabelText(`Your choice, ${MEMORY_PROFILE}`)).toBeTruthy();
      expect(screen.getByLabelText(`Saved on ${entry.name}, alpha/plugins/perception/memory/other`)).toBeTruthy();
      await fireEvent.press(screen.getByRole("button", { name: "Keep my choice" }));
      expect(deciding.props.onDecideProfile).toHaveBeenLastCalledWith("memory", "mine");
      await fireEvent.press(screen.getByRole("button", { name: "Use saved" }));
      expect(deciding.props.onDecideProfile).toHaveBeenLastCalledWith("memory", "theirs");
      if (where === "part") {
        await fireEvent.press(screen.getByRole("button", { name: "Continue" })); // Back to the layer
        await fireEvent.press(screen.getByRole("button", { name: "Continue" })); // Back to the step
      }
    }
    expect(screen.getByRole("button", { name: "Continue to install" }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  it("33403078 review: 03 and 04 never take a change they would not keep: a part whose new source is not saved is shown as it stands, said so", async () => {
    const draft = replaced();
    const caps = steps("capabilities", inline(draft));
    const page = await render(caps.element);
    const tool = screen.getByRole("switch", { name: "Tool memory" });
    expect(tool.props.accessibilityState ?? {}).toMatchObject({ disabled: true });
    await fireEvent.press(tool);
    expect(caps.props.onSet).not.toHaveBeenCalled();
    expect(screen.getByText("The new source of Memory isn’t saved yet, so it can’t be changed here. Go back to 01 Parts to save or undo it.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Back to 01 Parts" }));
    expect(caps.props.onAdvance).toHaveBeenCalledWith("parts");

    const models = steps("models", inline(draft));
    await page.rerender(models.element);
    expect(screen.getByText("The new source of Memory isn’t saved yet, so it can’t be changed here. Go back to 01 Parts to save or undo it.")).toBeTruthy();
    // Changed, the models are reviewed before they are saved, never saved unchecked.
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    expect(models.props.onReview).toHaveBeenCalledTimes(1);
    expect(models.props.onSave).not.toHaveBeenCalled();

    // 33403078 re-review: what a newer reading left to decide, decided here before going on.
    const mine = draft.profiles[0]!;
    const conflicted: Draft = { ...newDraft(INLINE, NOW), profileConflicts: [{ section: "memory", mine, theirs: "profiles/alpha/plugins/perception/memory/other" }] };
    for (const stage of ["capabilities", "models"] as const) {
      const deciding = steps(stage, inline(conflicted, { plan: { state: "planned", stage: "whole", plan: { ...PLAN, holds: true }, draft: conflicted } }));
      await page.rerender(deciding.element);
      expect(screen.getByText("Decide what changed on the Host first.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Continue" }).props.accessibilityState).toMatchObject({ disabled: true });
      await fireEvent.press(screen.getByRole("button", { name: "Use saved" }));
      expect(deciding.props.onDecideProfile).toHaveBeenCalledWith("memory", "theirs");
    }
  });

  it("a7c08e6e review: saved on the Host, its request not cleared here, the step stays, said so (ProfileHold); let go, its form read again before going on (ProfileReload)", async () => {
    const draft = newDraft(INLINE, NOW);
    // a7c08e6e re-review: one not read as succeeded is never said saved.
    const page = await render(steps("parts", inline(draft, { asked: { step: "storage", change: "save", ended: "failed" } })).element);
    for (const ended of ["failed", undefined] as const) {
      await page.rerender(steps("parts", inline(draft, { asked: { step: "storage", change: "save", ...(ended === undefined ? {} : { ended }) } })).element);
      expect(screen.getByRole("header", { name: "This device couldn’t finish with what it asked" })).toBeTruthy();
      expect(screen.queryByText("Saved · No need to save again")).toBeNull();
    }
    const held = steps("parts", inline(draft, { asked: { step: "storage", change: "save", ended: "succeeded" } }));
    await page.rerender(held.element);
    expect(screen.getByRole("header", { name: "Settings source saved" })).toBeTruthy();
    expect(screen.getByLabelText(`${entry.name}, Saved · No need to save again`)).toBeTruthy();
    expect(screen.getByLabelText("On this device, Couldn’t clear the completed request")).toBeTruthy();
    expect(screen.getByLabelText("Saved settings, Waiting to read back")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Retry cleanup" }));
    expect(held.props.onCheckAsked).toHaveBeenCalledTimes(1);
    expect(held.props.onAdvance).not.toHaveBeenCalled();

    // Let go, the form not read: its choices kept, nothing edited until it is; read again as asked.
    const failed = { ...inline(draft), form: { state: "failed" as const, code: "unreachable", details: null, message: "No route to the Host" } };
    const reloading = steps("parts", failed, { reloading: true });
    await page.rerender(reloading.element);
    expect(screen.getByRole("header", { name: "Check saved settings" })).toBeTruthy();
    expect(screen.getByLabelText("Saved settings, Couldn’t read the saved source")).toBeTruthy();
    expect(screen.getByLabelText("Next step, Continue after the settings match")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Read again" }));
    expect(reloading.props.onRead).toHaveBeenCalledTimes(1);
    const reading = steps("parts", { ...inline(draft), form: { state: "reading" } }, { reloading: true });
    await page.rerender(reading.element);
    expect(screen.getByLabelText("Saved settings, Reading the saved source")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Read again" }).props.accessibilityState).toMatchObject({ disabled: true });

    // a7f52003 review: the choices kept here not read: none shown or made over them; read again.
    const unread = steps("capabilities", { ...state({ kept: "unreadable" }), draft: null });
    await page.rerender(unread.element);
    expect(screen.getByRole("header", { name: "Can’t read the draft" })).toBeTruthy();
    expect(screen.queryByText(/couldn’t keep your choices/)).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(unread.props.onRead).toHaveBeenCalledTimes(1);
  });

  it("01 Parts: the bundle and its Avatar ID; where each layer is written, chosen section by section; on to install, or back to Setup", async () => {
    const shown = steps("parts", state());
    const page = await render(shown.element);
    expect(screen.getByRole("header", { name: "01  Parts" })).toBeTruthy();
    expect(screen.getByText("Step 1 of 5 · alpha")).toBeTruthy();
    expect(screen.getByText("Avatar ID · alpha")).toBeTruthy();
    for (const layer of ["Host configuration", "Agent configuration", "Plugin configuration"]) expect(screen.getByLabelText(new RegExp(`^${layer}, `))).toBeTruthy();
    // A layer's sections as their modules name them, never their keys.
    expect(screen.getByLabelText(/^Plugin configuration, .*Conversation loop.*Memory/)).toBeTruthy();
    expect(buttons().indexOf("Continue to install")).toBeLessThan(buttons().indexOf("Back to Setup"));

    await fireEvent.press(screen.getByLabelText(/^Plugin configuration, /));
    await fireEvent.press(screen.getByLabelText(/^Memory, /)); // Its source chosen in the picker, on the layer's page
    expect(screen.getAllByRole("radio").length).toBeGreaterThan(0);
    await fireEvent.press(screen.getAllByRole("radio").at(-1)!); // Written in the bundle
    expect(shown.props.onChoose).toHaveBeenCalledWith("memory", null);
    expect(shown.props.onAdvance).not.toHaveBeenCalled(); // Choosing moves nothing on
    expect(screen.queryByTestId("picker-panel")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Continue" })); // Back to the step

    await fireEvent.press(screen.getByRole("button", { name: "Continue to install" }));
    expect(shown.props.onAdvance).toHaveBeenCalledWith("install");
    await fireEvent.press(screen.getByRole("button", { name: "Back to Setup" }));
    expect(shown.props.onLeave).toHaveBeenCalled();
    expect(page).toBeTruthy();
  });

  it("02 Install: what the parts need read first, nothing installed until asked; then installing as the Host reports it, cancelable; held already, nothing downloaded", async () => {
    const draft = newDraft(FORM, NOW);
    const planning = steps("install", state({ plan: { state: "planning", stage: "parts" } }, draft));
    const page = await render(planning.element);
    expect(screen.getByRole("header", { name: "02  Install" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reading what installing needs" }).props.accessibilityState).toMatchObject({ disabled: true, busy: true });

    const planned = steps("install", state({ plan: { state: "planned", stage: "parts", plan: PLAN, draft } }, draft));
    await page.rerender(planned.element);
    expect(screen.getByText("213 packages now, then up to 13 local inference packages")).toBeTruthy();
    expect(screen.getByText("3.3 GB needed · 8.6 GB available".replace("3.3 GB", "3300 MB").replace("8.6 GB", "8600 MB"))).toBeTruthy();
    expect(screen.getByText(/Model weights are separate/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Install and continue" }));
    expect(planned.props.onInstall).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole("button", { name: "Change parts" }));
    expect(planned.props.onAdvance).toHaveBeenCalledWith("parts");

    // Too little room: said, and not installed.
    await page.rerender(steps("install", state({ plan: { state: "planned", stage: "parts", plan: { ...PLAN, room_bytes: 1_000_000 }, draft } }, draft)).element);
    expect(screen.getByText("Not enough free space on the Host for this installation.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Install and continue" }).props.accessibilityState.disabled).toBe(true);

    // Installing: its phase and bytes as reported, a bar only for a total the Host gave.
    const running = install("running", { progress: { completed: 464_000_000, total: 773_000_000, unit: "bytes", item: "livekit-1.0.whl" } });
    const installing = steps("install", state({ asked: { step: "accepted", change: "install", operation: running, stale: false } }, draft));
    await page.rerender(installing.element);
    expect(screen.getByRole("header", { name: "Installing parts" })).toBeTruthy();
    expect(screen.getByText("464 MB / 773 MB · 60%")).toBeTruthy();
    expect(screen.getByText("livekit-1.0.whl")).toBeTruthy();
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.getByText("Leaving stops the wait. Installation may continue.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel installation" }));
    expect(installing.props.onCancel).toHaveBeenCalled();
    await page.rerender(steps("install", state({ asked: { step: "accepted", change: "install", operation: install("running"), stale: false } }, draft)).element);
    expect(screen.queryByRole("progressbar")).toBeNull();

    // Failed: said, then planned again; held already: on without a download.
    const failed = steps("install", state({ asked: { step: "ended", change: "install", operation: install("failed", { error: { code: "install_failed", message: "glibc too old" } }), summary: null } }, draft));
    await page.rerender(failed.element);
    expect(screen.getByText("glibc too old")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(failed.props.onDone).toHaveBeenCalled();
    expect(failed.props.onPlan).toHaveBeenCalledWith("parts");
    // 33403078 review: installing counts the packages installed, as the Host reports them.
    const counting = install("running", { phase: "installing", progress: { completed: 128, total: 213, unit: "packages", item: "numpy-2.3.whl" } });
    await page.rerender(steps("install", state({ asked: { step: "accepted", change: "install", operation: counting, stale: false } }, draft)).element);
    expect(screen.getByLabelText("Packages installed, 128 of 213")).toBeTruthy();
    expect(screen.getByLabelText("Current package, numpy-2.3.whl")).toBeTruthy();
    expect(screen.getByRole("progressbar").props.accessibilityValue).toEqual({ min: 0, max: 213, now: 128 });

    const held = steps("install", state({ plan: { state: "planned", stage: "parts", plan: { ...PLAN, holds: true }, draft } }, draft));
    await page.rerender(held.element);
    expect(screen.getByText("The Host already has the packages these parts need. Nothing is downloaded.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    expect(held.props.onAdvance).toHaveBeenCalledWith("capabilities");

    // Review: a plan refused on a Host that installs is read again; only one that installs nothing goes on.
    const refused = steps("install", state({ plan: { state: "refused", stage: "parts", code: "install_unavailable", message: "Setup ended with exit code 1", draft } }, draft));
    await page.rerender(refused.element);
    expect(screen.queryByRole("header", { name: "This Host installs no packages" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(refused.props.onPlan).toHaveBeenCalledWith("parts");
    const source = steps("install", { ...state({ plan: { state: "refused", stage: "parts", code: "install_unavailable", message: "Runs from source", draft } }, draft), form: { state: "read", form: { ...FORM, installs: false }, at: NOW } });
    await page.rerender(source.element);
    expect(screen.getByRole("header", { name: "This Host installs no packages" })).toBeTruthy();
  });

  it("03 Capabilities: each switch as its module names it, by section; the local inference recalculated for the choices; installed, then the models", async () => {
    const draft = newDraft(FORM, NOW);
    const exact: InstallPlan = { ...PLAN, local_inference_packages: 6, local_inference_up_to_bytes: 42_000_000, local_inference_exact: true, needs_bytes: 168_000_000 };
    const shown = steps("capabilities", state({ plan: { state: "planned", stage: "whole", plan: exact, draft } }, draft));
    const page = await render(shown.element);
    expect(screen.getByRole("header", { name: "03  Capabilities" })).toBeTruthy();
    expect(screen.getByRole("header", { name: "Memory" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Conversation memory" })).toBeTruthy();
    // A switch whose runners run on this machine says so; another, its purpose.
    expect(screen.getByRole("switch", { name: "Speaker recognition" }).props.accessibilityHint).toBe(`Runs on ${entry.name}`);
    expect(screen.getByRole("switch", { name: "Image input" }).props.accessibilityHint).toBe("Share images with the conversation model");
    expect(screen.getByText("6 packages · 42 MB · 168 MB free space needed")).toBeTruthy();
    await fireEvent.press(screen.getByRole("switch", { name: "Tool memory" }));
    expect(shown.props.onSet).toHaveBeenCalledWith(["memory", "init_config", "tool", "enabled"], false);
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    expect(shown.props.onInstall).toHaveBeenCalledTimes(1);

    // The draft changed since: recalculating, nothing installed over the old plan.
    const changed = setValue(draft, FORM, ["memory", "init_config", "tool", "enabled"], false, NOW);
    await page.rerender(steps("capabilities", state({ plan: { state: "planned", stage: "whole", plan: exact, draft } }, changed)).element);
    expect(screen.getByLabelText("Local inference packages, Recalculating for your choices")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Recalculating for your choices" }).props.accessibilityState).toMatchObject({ disabled: true, busy: true });

    // Nothing to install: on to the models.
    const none = steps("capabilities", state({ plan: { state: "planned", stage: "whole", plan: { ...exact, local_inference_packages: 0 }, draft } }, draft));
    await page.rerender(none.element);
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    expect(none.props.onAdvance).toHaveBeenCalledWith("models");
    expect(none.props.onInstall).not.toHaveBeenCalled();

    // Review: a plan refused on a Host that installs is read again, never skipped as installing nothing.
    const refused = steps("capabilities", state({ plan: { state: "refused", stage: "whole", code: "install_unavailable", message: "The packages installed do not serve memory", draft } }, draft));
    await page.rerender(refused.element);
    expect(screen.getByLabelText("Local inference packages, The plan couldn’t be read: The packages installed do not serve memory")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(refused.props.onPlan).toHaveBeenCalledWith("whole");
    expect(refused.props.onAdvance).not.toHaveBeenCalled();

    // A Host whose Setup installs nothing (it runs from source): on to the models.
    const source = { ...FORM, installs: false };
    const unavailable = steps("capabilities", { ...state({ plan: { state: "refused", stage: "whole", code: "install_unavailable", message: "Runs from source", draft } }, draft), form: { state: "read", form: source, at: NOW } });
    await page.rerender(unavailable.element);
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    expect(unavailable.props.onAdvance).toHaveBeenCalledWith("models");

    const installed = steps("capabilities", state({ asked: { step: "ended", change: "install", operation: install("succeeded", { result: { packages: ["a", "b", "c", "d", "e", "f"], download_bytes: 42_000_000 } }), summary: null } }, draft));
    await page.rerender(installed.element);
    expect(screen.getByLabelText("Local inference packages installed, Local inference packages: 6 packages, 42 MB")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Choose models" }));
    expect(installed.props.onInstalled).toHaveBeenCalled();
  });

  it("04 Models: by part as their modules name them, a role where none does; each chosen in the picker on the step; saved only with a change, then on", async () => {
    const draft = newDraft(FORM, NOW);
    const shown = steps("models", state({}, draft));
    const page = await render(shown.element);
    expect(screen.getByRole("header", { name: "04  Models" })).toBeTruthy();
    expect(screen.getByRole("header", { name: "Conversation loop" })).toBeTruthy();
    // A part's only model as two fields, its provider and its model (the handoff's 04 Models).
    expect(screen.getByLabelText(/^Provider, OpenAI$/)).toBeTruthy();
    expect(screen.getByLabelText(/^Model, [^·]+$/)).toBeTruthy();
    expect(screen.getByLabelText(/^Conversation, OpenAI · gpt-4o/)).toBeTruthy();
    expect(screen.getAllByLabelText(/^Embedding, OpenAI · text-embedding-3-small/).length).toBe(2);
    expect(screen.getByRole("header", { name: "Speech recognition" })).toBeTruthy();
    expect(screen.getByLabelText(/^Recognition model, /)).toBeTruthy();
    // Never a raw path.
    expect(screen.queryByText(/init_config|conversation_delta/)).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    expect(shown.props.onAdvance).toHaveBeenCalledWith("credentials"); // Nothing changed: nothing saved
    expect(shown.props.onSave).not.toHaveBeenCalled();

    const changed = steps("models", state({}, setValue(draft, FORM, ["voice", "stt", "init_config", "model"], "whisper-1", NOW)));
    await page.rerender(changed.element);
    await fireEvent.press(screen.getByLabelText(/^Recognition model, whisper-1/)); // Chosen in the picker, on this step
    expect(screen.getAllByRole("radio").length).toBeGreaterThan(0);
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(changed.props.onSet).not.toHaveBeenCalled(); // Browsed and cancelled: nothing written
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    expect(changed.props.onReview).toHaveBeenCalledTimes(1); // Checked first, then saved as reviewed

    await page.rerender(steps("models", state({ review: { state: "checking" } }, draft)).element);
    expect(screen.getByRole("header", { name: "Checking the change" })).toBeTruthy();
  });

  it("review of fcbc9198: the form read again, or not read now, over one read before: its fields kept as last read, each picker saying so (nothing offered to change meanwhile), Read again reading the form alone", async () => {
    const draft = newDraft(FORM, NOW);
    const shown = steps("models", state({}, draft));
    const page = await render(shown.element);
    await page.rerender(steps("models", state({ form: { state: "reading" } }, draft), { onRead: shown.props.onRead }).element);
    expect(screen.getByRole("header", { name: "04  Models" })).toBeTruthy(); // Still the step, as last read
    await fireEvent.press(screen.getByLabelText(/^Recognition model, /));
    expect(screen.getByText("Reading the list…")).toBeTruthy();
    expect(screen.queryAllByRole("radio")).toEqual([]);
    await page.rerender(steps("models", state({ form: { state: "failed", code: "unreachable", details: null, message: "no route" } }, draft), { onRead: shown.props.onRead }).element);
    expect(screen.getByText("The list couldn’t be read. Your choice is kept.")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Read again"));
    expect(shown.props.onRead).toHaveBeenCalledTimes(1);
    expect(shown.props.onSet).not.toHaveBeenCalled();
  });

  it.each([
    [1920, 1],
    [1440, 1],
    [1024, 1],
    [390, 1],
    [320, 2],
  ] as const)("at %i points, text ×%i: each step's heading and actions, none cut", async (width, scale) => {
    mockSize.width = width;
    mockSize.scale = scale;
    const draft = newDraft(FORM, NOW);
    const page = await render(steps("parts", state({}, draft)).element);
    for (const [stage, editor] of [
      ["parts", state({}, draft)],
      ["install", state({ plan: { state: "planned", stage: "parts", plan: PLAN, draft } }, draft)],
      ["capabilities", state({ plan: { state: "planned", stage: "whole", plan: { ...PLAN, local_inference_exact: true }, draft } }, draft)],
      ["models", state({}, draft)],
    ] as const) {
      await page.rerender(steps(stage, editor).element);
      expect(screen.getByText(`Step ${["parts", "install", "capabilities", "models"].indexOf(stage) + 1} of 5 · alpha`)).toBeTruthy();
      for (const one of screen.getAllByRole("button")) expect(one.props.accessibilityLabel).toBeTruthy();
    }
    const actions = screen.getByTestId("page-actions");
    expect(actions.props.style).toEqual(expect.objectContaining({ flexDirection: width <= 390 ? "column" : "row" }));
  });

  it("in Chinese, with no English left, the modules' own names in Chinese", async () => {
    const draft = newDraft(FORM, NOW);
    const page = await render(zh(steps("parts", state({}, draft)).element));
    expect(englishShown([entry.name, "alpha", "Host", "Agent", "Avatar ID"])).toEqual([]);
    await page.rerender(zh(steps("install", state({ plan: { state: "planned", stage: "parts", plan: PLAN, draft } }, draft)).element));
    expect(englishShown([entry.name, "alpha", "MB", "GB"])).toEqual([]);
    await page.rerender(zh(steps("capabilities", state({ plan: { state: "planned", stage: "whole", plan: { ...PLAN, local_inference_exact: true }, draft } }, draft)).element));
    expect(screen.getByRole("switch", { name: "对话记忆" })).toBeTruthy();
    expect(englishShown([entry.name, "alpha", "MB"])).toEqual([]);
    await page.rerender(zh(steps("models", state({}, draft)).element));
    expect(screen.getByRole("header", { name: "对话循环" })).toBeTruthy();
    // Model and provider names are names, in any language.
    expect(englishShown([entry.name, "alpha", "OpenAI", "Google", "gpt-5.6-luna", "gpt-4o", "gemini-2.5-flash", "text-embedding-3-small", "gpt-4o-transcribe", "gpt-4o-mini-tts", "ash"])).toEqual([]);
  });
});
