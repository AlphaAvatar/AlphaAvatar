/**
 * Setup's editing pages (Batch 3 Setup unit C): a saved bundle's form as the Host's declarations
 * give it, the draft's check and what saving would affect, the packages a draft needs, the
 * conflicts to decide, what was asked as the Host answers it; a file's text, masked or editable;
 * the repair after an update by the Host's own outcome. At each of the four sizes, 320 points
 * wide with text at 200%, and in Chinese with no English left; actions after the content, the
 * main one first, as the Brand System lays them out.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { useState, type ReactElement } from "react";

import { TextProvider } from "../../src/i18n";
import type { LastUpgrade, OperationView, SaveReview, SetupForm } from "../../src/protocol";
import { BundleEditorScreen, type BundleEditorProps } from "../../src/screens/settings/hosts/host/setup/edit/BundleEditorScreen";
import { OriginalFileScreen, type OriginalFileProps } from "../../src/screens/settings/hosts/host/setup/file/OriginalFileScreen";
import { RepairScreen, type RepairProps } from "../../src/screens/settings/hosts/host/setup/repair/RepairScreen";
import type { ConnectionState } from "../../src/services/hosts/host/connection/connection-view";
import { current } from "../../src/services/hosts/host/connection/connection-view";
import type { HostEntry } from "../../src/services/hosts/host-registry";
import { chooseProfile, decideProfile, newDraft, onlyAt, rebase, setValue, type Draft } from "../../src/services/hosts/host/setup/edit/draft";
import type { SetupEditorState } from "../../src/services/hosts/host/setup/edit/setup-editor";
import type { RepairState } from "../../src/services/hosts/host/setup/repair/repair";
import { MOBILE, NOW, avatarView, checkEnded, connected, runOf, savedHost } from "../support/screens";
import { englishShown } from "../support/no-english";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => false) };
const mockSize = { width: 1440, scale: 1 };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined, useLocalSearchParams: () => ({ id: "host-a" }) }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/components/shell/layout", () => {
  const actual = jest.requireActual<typeof import("../../src/components/shell/layout")>("../../src/components/shell/layout");
  return { ...actual, useLayout: () => actual.layoutFor(mockSize.width, mockSize.scale) };
});

beforeEach(() => {
  mockSize.width = 1440;
  mockSize.scale = 1;
});

const FORM = (JSON.parse(readFileSync(join(__dirname, "../contract/fixtures/setup-form.json"), "utf8")) as { readonly body: SetupForm }).body;
const LANGUAGE = ["voice", "stt", "init_config", "language"];
const SERVER = ["tools", "mcp", "servers", "docs", "url"];

/** The recorded form with an MCP server written, its address wrong and its header's credential
 * written in the same file (masked, as the Host answers it). */
function served(): SetupForm {
  const tools = FORM.values["tools"] as Record<string, Record<string, unknown>>;
  const docs = { url: "https://wrong.invalid/mcp", headers: { "X-Session": "[redacted]" }, transport: "streamable_http" };
  return { ...FORM, values: { ...FORM.values, tools: { ...tools, mcp: { ...tools["mcp"], servers: { docs } } } } };
}
/** `form` as read once another page saved `value` at `path`, every file at a new revision. */
function savedElsewhere(form: SetupForm, path: readonly string[], value: unknown, revision: string): SetupForm {
  const values = structuredClone(form.values) as Record<string, unknown>;
  let node = values;
  for (const key of path.slice(0, -1)) node = node[key] as Record<string, unknown>;
  node[path[path.length - 1]!] = value;
  const models = form.models.map((one) => (one.kind === "setting" && one.path.join(".") === path.join(".") ? { ...one, value: value as string } : one));
  return { ...form, values, models, files: form.files.map((file) => ({ ...file, revision: `sha256:${revision.repeat(64)}` })) };
}
const SIZES = [
  [1920, 1],
  [1440, 1],
  [1024, 1],
  [390, 1],
  [320, 2],
] as const;
const buttons = () => screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string);
const zh = (page: ReactElement) => (
  <TextProvider language="zh-Hans" system="en">
    {page}
  </TextProvider>
);

function operation(kind: OperationView["kind"], state: OperationView["state"], more: Partial<OperationView> = {}): OperationView {
  return { id: "op1", kind, target: { bundle: "alpha" }, state, phase: state, progress: null, checks: null, cancellable: false, error: null, key: "k", requested_by: { kind: "device", device: "d" }, created_at: "2026-12-28T00:00:00Z", started_at: null, ended_at: null, revision: 1, result: null, ...more };
}

function state(change: Partial<SetupEditorState> = {}, draft: Draft = newDraft(FORM, NOW)): SetupEditorState {
  return { form: { state: "read", form: FORM, at: NOW }, draft, kept: "kept", finish: "none", review: { state: "none" }, asked: { step: "idle" }, parts: { installs: false, parts: [], environment: null }, plan: { state: "none" }, ...change };
}

function editor(entry: HostEntry, editorState: SetupEditorState, connection: ConnectionState = connected(entry), more: Partial<BundleEditorProps> = {}) {
  const props: BundleEditorProps = {
    entry,
    connection,
    now: NOW,
    client: MOBILE,
    problem: null,
    onRetry: jest.fn(),
    bundle: "alpha",
    editor: editorState,
    focus: null,
    onSet: jest.fn(),
    onUnset: jest.fn(),
    onRevert: jest.fn(),
    onRestore: jest.fn(),
    onChoose: jest.fn(),
    onDecide: jest.fn(),
    onDecideProfile: jest.fn(),
    onDiscard: jest.fn(),
    onRead: jest.fn(),
    onCheck: jest.fn(),
    onSave: jest.fn(),
    onInstall: jest.fn(),
    onCancel: jest.fn(),
    onCheckAsked: jest.fn(),
    onDone: jest.fn(),
    onReconnect: jest.fn(),
    onBack: jest.fn(),
    onOpenFile: jest.fn(),
    onCredentials: jest.fn(),
    onPlan: jest.fn(),
    onAvatar: jest.fn(),
    ...more,
  };
  return { props, element: <BundleEditorScreen {...props} /> };
}

describe("a saved bundle's editor", () => {
  it.each(SIZES)("at %i points, text ×%i: every part of the form, by its declarations; nothing to check before a change", async (width, scale) => {
    mockSize.width = width;
    mockSize.scale = scale;
    const entry = savedHost();
    await render(editor(entry, state()).element);
    expect(screen.getAllByRole("header", { name: "Edit configuration" }).length).toBeGreaterThan(0);
    // Models by the part each is of, as first Setup groups them, named as their modules name them.
    for (const group of ["Conversation loop", "Memory", "Persona", "Speech recognition", "Speech synthesis", "Capabilities", "Implementations", "Profiles", "Advanced settings", "Credentials", "Original files"]) expect(screen.getByRole("header", { name: group })).toBeTruthy();
    expect(screen.getAllByLabelText(/^Embedding, /).length).toBe(2); // Memory's and Persona's, each under its part
    // A value written outside the offered ones shown as written.
    expect(screen.getAllByText("my-own-transcriber").length).toBeGreaterThan(0);
    const check = screen.getByRole("button", { name: "Check changes" });
    expect(check.props.accessibilityState.disabled).toBe(true);
    expect(buttons().indexOf("Check changes")).toBeLessThan(buttons().indexOf("Back to Setup"));
  });

  it("review of 2b15ffb9: a part's implementation in the shared picker, named as its module names it: its candidates alone, the current one checked; chosen once, for that part alone; Cancel, Esc or outside nothing; its path and package in its details only", async () => {
    const entry = savedHost();
    const form: SetupForm = { ...FORM, parts: FORM.parts.map((part) => (part.location === "voice.tts.plugin" ? { ...part, offered: part.offered.map((one) => (one.name === "voiceai" ? { ...one, installed: false, package: "alphaavatar-plugins-voice" } : one)) } : part)) };
    const shown = editor(entry, state({ form: { state: "read", form, at: NOW } }, newDraft(form, NOW)));
    await render(shown.element);
    // Its row: the module's name and the implementation written, no path.
    const row = screen.getByLabelText("Speech synthesis, openai");
    expect(screen.queryByText("voice.tts.plugin")).toBeNull();
    for (const close of [
      () => fireEvent.press(screen.getByRole("button", { name: "Cancel" })),
      () => fireEvent(screen.getByTestId("picker-panel"), "keyDown", { nativeEvent: { key: "Escape" }, preventDefault: () => undefined }),
      () => fireEvent.press(screen.getByTestId("picker-outside", { includeHiddenElements: true })),
    ]) {
      await act(async () => fireEvent.press(row));
      expect(within(screen.getByTestId("picker-panel")).getByRole("header").props.children).toBe("Speech synthesis");
      expect(screen.getAllByRole("radio").map((one) => [one.props.accessibilityLabel, one.props.accessibilityState?.checked])).toEqual([
        ["openai", true],
        ["voiceai, Not installed", false], // Chosen, the save installs it
        ["Off", false], // Speech synthesis may be off
      ]);
      await act(async () => close());
      expect(screen.queryByTestId("picker-panel")).toBeNull();
    }
    expect(shown.props.onSet).not.toHaveBeenCalled();
    await act(async () => fireEvent.press(row));
    expect(screen.queryByText("voice.tts.plugin")).toBeNull();
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Show details", expanded: false })));
    expect(screen.getByText("voice.tts.plugin")).toBeTruthy();
    expect(screen.getByText("voiceai · Installed by alphaavatar-plugins-voice")).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByRole("radio", { name: "voiceai, Not installed" })));
    expect(shown.props.onSet).toHaveBeenCalledTimes(1);
    expect(shown.props.onSet).toHaveBeenCalledWith(["voice", "tts", "plugin"], "voiceai");
    expect(screen.queryByTestId("picker-panel")).toBeNull();
  });

  it("review of 2b15ffb9: a part that may be off offers Off, checked while off; a value written that none offers is kept to compare, chosen again only as asked; being read again, the list says so", async () => {
    const entry = savedHost();
    const values = structuredClone(FORM.values) as { voice: { stt: { plugin: string } } };
    values.voice.stt.plugin = "my-own-stt"; // Written by hand, offered by no installed package
    const form: SetupForm = { ...FORM, values, parts: FORM.parts.map((part) => (part.location === "voice.stt.plugin" ? { ...part, value: "my-own-stt" } : part)) };
    const shown = editor(entry, state({ form: { state: "read", form, at: NOW } }, newDraft(form, NOW)));
    const view = await render(shown.element);
    await act(async () => fireEvent.press(screen.getByLabelText("Virtual character, Off")));
    expect(screen.getAllByRole("radio").map((one) => [one.props.accessibilityLabel, one.props.accessibilityState?.checked])).toEqual([
      ["airi", false],
      ["Off", true],
    ]);
    await act(async () => fireEvent.press(screen.getByRole("radio", { name: "airi" })));
    expect(shown.props.onSet).toHaveBeenLastCalledWith(["character", "plugin"], "airi");
    await act(async () => fireEvent.press(screen.getByLabelText("Speech recognition, my-own-stt")));
    expect(screen.getByText("“my-own-stt” is no longer available. Choose again.")).toBeTruthy();
    expect(screen.queryAllByRole("radio")).toEqual([]);
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Choose again" })));
    expect(screen.getAllByRole("radio").map((one) => [one.props.accessibilityLabel, one.props.accessibilityState?.checked])).toEqual([["openai_realtime", false], ["openai_segment", false], ["Off", false]]);
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Cancel" })));
    expect(shown.props.onSet).toHaveBeenCalledTimes(1);
    // Read again: the page as last read, the list saying it is read.
    await view.rerender(editor(entry, state({ form: { state: "reading" } }, newDraft(form, NOW)), connected(entry), { onSet: shown.props.onSet }).element);
    await act(async () => fireEvent.press(screen.getByLabelText("Virtual character, Off")));
    expect(screen.getByText("Reading the list…")).toBeTruthy();
    expect(screen.queryAllByRole("radio")).toEqual([]);
  });

  it("lists a variable once for each source and state its reads find, never merged by its name", async () => {
    const entry = savedHost();
    const need = FORM.needs[0]!;
    const form: SetupForm = { ...FORM, needs: [need, { ...need, source: "env_file", state: "set", purpose: "an MCP server's header" }] };
    await render(editor(entry, { ...state(), form: { state: "read", form, at: NOW } }).element);
    expect(screen.getAllByText(need.name)).toHaveLength(2);
  });

  it("with a change: checked first, then what saving would write, whom it affects and when it takes effect", async () => {
    const entry = savedHost();
    const draft = setValue(newDraft(FORM, NOW), FORM, LANGUAGE, "en", NOW);
    const shown = editor(entry, state({}, draft));
    const page = await render(shown.element);
    await fireEvent.press(screen.getByRole("button", { name: "Check changes" }));
    expect(shown.props.onCheck).toHaveBeenCalledTimes(1);

    const review: SaveReview = { bundle: "alpha", files: [{ name: "profiles/alpha/plugins/foundation/voice/main", file: "profiles/alpha/plugins/foundation/voice/main", base_revision: `sha256:${"1".repeat(64)}`, revision: `sha256:${"2".repeat(64)}`, bundles: ["alpha", "beta"], removed: [] }], reaches: ["alpha", "beta"], unread_bundles: [], unavailable: [], dependencies: [] };
    const running = connected(entry, { avatar: current(avatarView({ state: "running", run: runOf() }), NOW) });
    const { editor: _old, connection: _was, ...handlers } = shown.props;
    await page.rerender(editor(entry, state({ review: { state: "checked", review, draft } }, draft), running, handlers).element);
    expect(screen.getByRole("header", { name: "Save changes?" })).toBeTruthy();
    expect(screen.getByText("1111…1111 → 2222…2222")).toBeTruthy();
    expect(screen.getByText("alpha, beta")).toBeTruthy();
    expect(screen.getByText("Avatar is running: the saved changes take effect at its next start.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Save changes" }));
    expect(shown.props.onSave).toHaveBeenCalledTimes(1);
  });

  it("a profile chosen where the bundle writes the section itself: the section locked, what it removes shown, saved only confirmed", async () => {
    const entry = savedHost();
    const inline: SetupForm = { ...FORM, sections: FORM.sections.map((one) => (one.section === "voice" ? { ...one, file: "bundles/alpha" } : one)), written: [...FORM.written.filter((key) => key.path[0] !== "voice"), { path: ["voice"], line: 20, expression: false }, { path: ["voice", "stt"], line: 21, expression: false }, { path: ["voice", "stt", "init_config"], line: 23, expression: false }] };
    const draft = chooseProfile(newDraft(inline, NOW), inline, "voice", "alpha/plugins/foundation/voice/main", NOW);
    const read = { form: { state: "read" as const, form: inline, at: NOW } };
    const shown = editor(entry, state(read, draft), connected(entry), { focus: "voice.stt.init_config.language" });
    const page = await render(shown.element);
    expect(screen.getByText(/^Switching to profiles\/alpha\/plugins\/foundation\/voice\/main: save this switch first/)).toBeTruthy();
    expect(screen.queryByText("language")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Done" }));

    const review: SaveReview = { bundle: "alpha", files: [], reaches: ["alpha"], unread_bundles: [], unavailable: [], dependencies: [] };
    const { editor: _old, connection: _was, focus: _focus, ...handlers } = shown.props;
    await page.rerender(editor(entry, state({ ...read, review: { state: "checked", review, draft } }, draft), connected(entry), handlers).element);
    await fireEvent.press(screen.getByRole("button", { name: "Check changes" }));
    expect(screen.getByRole("header", { name: "Settings removed from the bundle" })).toBeTruthy();
    expect(screen.getByText("Lines 20–23")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save changes" }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByRole("switch", { name: "Remove these settings from the bundle" }));
    await fireEvent.press(screen.getByRole("button", { name: "Save changes" }));
    expect(shown.props.onSave).toHaveBeenCalledWith({ replacing: true });
  });

  it("a profile choice saved elsewhere and left for later: its section stays locked, and keeping it chooses it again", async () => {
    const entry = savedHost();
    const name = "alpha/plugins/foundation/voice/main";
    const inline: SetupForm = { ...FORM, sections: FORM.sections.map((one) => (one.section === "voice" ? { ...one, file: "bundles/alpha" } : one)) };
    const latest: SetupForm = { ...inline, profiles: inline.profiles.map((one) => (one.name === `profiles/${name}` ? { ...one, revision: `sha256:${"7".repeat(64)}` } : one)) };
    const left = rebase(chooseProfile(newDraft(inline, NOW), inline, "voice", name, NOW), latest, NOW);
    const seen = { draft: left };
    // The page over the draft as the editor changes it.
    function Live() {
      const [draft, setDraft] = useState(left);
      const apply = (next: (was: Draft) => Draft) => setDraft((was) => (seen.draft = next(was)));
      const { props } = editor(entry, state({ form: { state: "read", form: latest, at: NOW } }, draft));
      return <BundleEditorScreen {...props} onSet={(path, value) => apply((was) => setValue(was, latest, path, value, NOW))} onDecideProfile={(section, keep) => apply((was) => decideProfile(was, latest, section, keep, NOW))} />;
    }
    await render(<Live />);
    await fireEvent.press(screen.getByLabelText(/^Configuration changed/));
    await fireEvent.press(screen.getByRole("button", { name: "Decide later" }));

    // Opened again before deciding: locked, and why; none of its settings can be set.
    await fireEvent.press(screen.getByLabelText(/^voice, bundles\/alpha/));
    expect(screen.getByText(/^Switching to profiles\/alpha\/plugins\/foundation\/voice\/main waits for your decision/)).toBeTruthy();
    expect(screen.queryByLabelText("Language")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Done" }));

    await fireEvent.press(screen.getByLabelText(/^Configuration changed/));
    await fireEvent.press(screen.getByRole("button", { name: "Keep mine" }));
    expect(seen.draft).toMatchObject({ changes: [], profileConflicts: [], profiles: [expect.objectContaining({ section: "voice", name, revision: `sha256:${"7".repeat(64)}` })] });
  });

  it("saved settings selecting a part not installed: its installation planned with no change, refused for want of room", async () => {
    const entry = savedHost();
    const unavailable = [{ location: "memory.plugin", implementation: "default", package: "alphaavatar-plugins-memory" }];
    const form = { ...FORM, unavailable, installs: true } as SetupForm;
    const read = { form: { state: "read" as const, form, at: NOW }, parts: { installs: true, parts: [], environment: null } };
    const shown = editor(entry, state(read, newDraft(form, NOW)));
    const page = await render(shown.element);
    await fireEvent.press(screen.getByLabelText(/^Install what the saved settings select/));
    expect(shown.props.onPlan).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Nothing else needs to change/)).toBeTruthy();

    const draft = newDraft(form, NOW);
    const plan = { holds: false, packages: 4, download_bytes: 32_000_000, local_inference_packages: 1, local_inference_up_to_bytes: 70_000_000, local_inference_exact: false, room_bytes: 100_000_000, needs_bytes: 400_000_000, machine: [], unpublished: false };
    const { editor: _old, connection: _was, ...handlers } = shown.props;
    await page.rerender(editor(entry, state({ ...read, plan: { state: "planned", stage: "whole", plan, draft } }, draft), connected(entry), handlers).element);
    expect(screen.getByText("4 · 32 MB to download")).toBeTruthy();
    expect(screen.getByText("400 MB needed · 100 MB available")).toBeTruthy();
    expect(screen.getByText(/More space needed/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Install packages" }).props.accessibilityState.disabled).toBe(true);

    await page.rerender(editor(entry, state({ ...read, plan: { state: "planned", stage: "whole", plan: { ...plan, room_bytes: 8_600_000_000 }, draft } }, draft), connected(entry), handlers).element);
    await fireEvent.press(screen.getByRole("button", { name: "Install packages" }));
    expect(shown.props.onInstall).toHaveBeenCalledTimes(1);
  });

  it("a7f52003 review: a draft this device can't read: none shown or made over it, read again as asked; saved, its draft not updated here: said so, only that done again, the address reviewed as last read", async () => {
    const entry = savedHost();
    const form = served();
    const read = { form: { state: "read" as const, form, at: NOW } };
    const unread = editor(entry, { ...state({ kept: "unreadable" }), draft: null, ...read }, connected(entry), { focus: SERVER.join("."), server: true, inSetup: true });
    const page = await render(unread.element);
    expect(screen.getByText(/can’t be read right now\. Nothing was sent and the draft wasn’t changed/)).toBeTruthy();
    expect(screen.queryByLabelText("Server address")).toBeNull();
    expect(buttons().slice(-2)).toEqual(["Read again", "Back to Setup"]);
    await fireEvent.press(screen.getByRole("button", { name: "Read again" }));
    expect(unread.props.onRead).toHaveBeenCalledTimes(1);

    // Saved on the Host, its draft not updated on this device: never continued or edited over it.
    const { editor: _old, connection: _was, ...handlers } = unread.props;
    const saved = { step: "ended" as const, change: "save" as const, operation: operation("setup.save", "succeeded", { result: { files: [{ name: "profiles/alpha/plugins/tools/tools/main" }] } }), summary: null };
    await page.rerender(editor(entry, { ...state({ asked: saved, finish: "failed", kept: "unreadable" }), draft: null, ...read }, connected(entry), handlers).element);
    expect(screen.getByText(/^Saved on My Mac, but the draft on this device can’t be read right now[^]*nothing is sent again\.$/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Unsaved changes/)).toBeNull();
    expect(buttons().slice(-2)).toEqual(["Update the draft again", "Back to Setup"]);
    await fireEvent.press(screen.getByRole("button", { name: "Update the draft again" }));
    expect(unread.props.onRead).toHaveBeenCalledTimes(2);
    expect(unread.props.onDone).not.toHaveBeenCalled();

    // Its review: the current address as the form last read it, never what an older reading said.
    const draft = setValue(newDraft(form, NOW), form, SERVER, "https://right.invalid/mcp", NOW);
    const moved = savedElsewhere(form, SERVER, "https://moved.invalid/mcp", "5");
    const review: SaveReview = { bundle: "alpha", files: [], reaches: ["alpha"], unread_bundles: [], unavailable: [], dependencies: [] };
    const reviewing = editor(entry, { ...state({ review: { state: "checked", review, draft: onlyAt(draft, SERVER.join(".")) } }, draft), form: { state: "read", form: moved, at: NOW } }, connected(entry), { ...handlers, focus: SERVER.join("."), server: true });
    await page.rerender(reviewing.element);
    await fireEvent.press(screen.getByRole("button", { name: "Review changes" }));
    expect(screen.getByLabelText("Current address, https://moved.invalid/mcp")).toBeTruthy();
  });

  it("25162a86 review (ServerAddress, EFieldsCheck): the address alone, edited, checked and confirmed apart from any other change of the draft; reviewed with the address as read and as typed, who shares it and where credentials may go; undone as it was", async () => {
    const entry = savedHost();
    const form = served();
    const read = { form: { state: "read" as const, form, at: NOW } };
    // A draft kept from before, of another setting: it neither enables this page's review nor shows here.
    const before = setValue(newDraft(form, NOW), form, LANGUAGE, "en", NOW);
    const opened = editor(entry, { ...state({}, before), ...read }, connected(entry), { focus: SERVER.join("."), server: true, inSetup: true });
    const page = await render(opened.element);
    expect(screen.getByRole("header", { name: "Edit server address" })).toBeTruthy();
    expect(screen.getByLabelText("Server, docs")).toBeTruthy();
    expect(screen.getByLabelText("Save to, My Mac · profiles/alpha/plugins/tools/tools/main")).toBeTruthy();
    // The address alone: none of its entry's other settings, its credential above all.
    expect(screen.queryByText(/X-Session|redacted|Headers|Transport|language/)).toBeNull();
    expect(screen.getByRole("button", { name: "Review changes" }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByLabelText(/^Server address, /)); // Typed in its edit panel
    await fireEvent.changeText(screen.getByLabelText("Server address"), "https://right.invalid/mcp");
    await fireEvent(screen.getByLabelText("Server address"), "blur");
    expect(opened.props.onSet).not.toHaveBeenCalled(); // Typed and left, not used: nothing written
    await fireEvent.press(screen.getByRole("button", { name: "Use this value" }));
    expect(opened.props.onSet).toHaveBeenCalledWith(SERVER, "https://right.invalid/mcp");

    // Typed: checked as this address alone, back to this page from the review.
    const draft = setValue(before, form, SERVER, "https://right.invalid/mcp", NOW);
    const { editor: _old, connection: _was, ...handlers } = opened.props;
    const at = (change: Partial<SetupEditorState>) => editor(entry, { ...state(change, draft), ...read }, connected(entry), handlers).element;
    await page.rerender(at({}));
    await fireEvent.press(screen.getByRole("button", { name: "Review changes" }));
    expect(opened.props.onCheck).toHaveBeenCalledTimes(1);

    // Its check answered: the address as read and as typed, the configurations its save reaches,
    // and that the service's credentials, never shown, may go to the new address; saved as asked.
    const review: SaveReview = { bundle: "alpha", files: [{ name: "profiles/alpha/plugins/tools/tools/main", file: "profiles/alpha/plugins/tools/tools/main", base_revision: `sha256:${"1".repeat(64)}`, revision: `sha256:${"2".repeat(64)}`, bundles: ["alpha", "beta"], removed: [] }], reaches: ["alpha", "beta"], unread_bundles: [], unavailable: [], dependencies: [] };
    const checked = { state: "checked" as const, review, draft: onlyAt(draft, SERVER.join(".")) };
    await page.rerender(at({ review: checked }));
    expect(screen.getByLabelText("Current address, https://wrong.invalid/mcp")).toBeTruthy();
    expect(screen.getByLabelText("New address, https://right.invalid/mcp")).toBeTruthy();
    expect(screen.getByLabelText("Configurations using it, alpha, beta")).toBeTruthy();
    expect(screen.getByText(/its saved credentials may be sent there/)).toBeTruthy();
    expect(screen.queryByText(/X-Session|redacted|language/)).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Save changes" }));
    expect(opened.props.onSave).toHaveBeenCalledTimes(1);
    // The draft changed after its check: nothing to save over it, checked again first.
    await page.rerender(at({ review: { state: "none" } }));
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Check again" }));
    expect(opened.props.onCheck).toHaveBeenCalledTimes(2);
    await fireEvent.press(screen.getByRole("button", { name: "Back to editing" }));
    expect(screen.getByRole("header", { name: "Edit server address" })).toBeTruthy();

    // Cancelled: put back as the draft held it when the page opened, back to the Setup.
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(opened.props.onRestore).toHaveBeenCalledTimes(1);
    expect(opened.props.onBack).toHaveBeenCalled();
    expect(opened.props.onRevert).not.toHaveBeenCalled();
    expect(opened.props.onDiscard).not.toHaveBeenCalled();

    // The file's address changed since it was typed (AddressConflict): the two compared, the
    // person's checked again or the latest kept; another setting's conflict not decided here.
    const moved = savedElsewhere(form, SERVER, "https://moved.invalid/mcp", "3");
    const conflicted = rebase(draft, moved, NOW);
    await page.rerender(editor(entry, { ...state({}, conflicted), form: { state: "read", form: moved, at: NOW } }, connected(entry), handlers).element);
    expect(screen.getByRole("button", { name: "Review changes" }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByLabelText(/^Server address changed, Compare/));
    expect(screen.getByLabelText("Your edit, https://right.invalid/mcp")).toBeTruthy();
    expect(screen.getByLabelText("Latest on My Mac, https://moved.invalid/mcp")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review my edit" }));
    expect(opened.props.onDecide).toHaveBeenLastCalledWith(SERVER, "mine");
    expect(opened.props.onCheck).toHaveBeenCalledTimes(3);

    // Another setting's conflict is not this page's: the address still reviewed.
    const other = savedElsewhere(form, LANGUAGE, "de", "4");
    const elsewhere = rebase(draft, other, NOW);
    await page.rerender(editor(entry, { ...state({}, elsewhere), form: { state: "read", form: other, at: NOW } }, connected(entry), handlers).element);
    expect(elsewhere.conflicts.map((one) => one.path)).toEqual([LANGUAGE]);
    await fireEvent.press(screen.getByRole("button", { name: "Back to editing" }));
    expect(screen.getByRole("button", { name: "Review changes" }).props.accessibilityState.disabled).toBe(false);

    // Saved, another change still a draft: said so, never taken for saved.
    const saved = { step: "ended" as const, change: "save" as const, operation: operation("setup.save", "succeeded", { result: { files: [{ name: "profiles/alpha/plugins/tools/tools/main" }] } }), summary: null };
    await page.rerender(editor(entry, { ...state({ asked: saved }, before), ...read }, connected(entry), handlers).element);
    expect(screen.getByLabelText("Unsaved changes, 1 change is still a draft on this device")).toBeTruthy();
    await page.rerender(editor(entry, { ...state({ asked: saved }, newDraft(form, NOW)), ...read }, connected(entry), handlers).element);
    expect(screen.queryByLabelText(/^Unsaved changes/)).toBeNull();

    // In Chinese, no English left but what the form gives.
    await page.rerender(zh(at({ review: checked })));
    expect(englishShown(["docs", "alpha", "beta", "alpha, beta", "profiles/alpha/plugins/tools/tools/main", "https://wrong.invalid/mcp", "https://right.invalid/mcp", "1111…1111 → 2222…2222"])).toEqual([]);
  });

  it("6fa4c7b1 review: a mapping whose entries one schema types shows each entry's settings by its key; the entries themselves, and a mapping of texts, in the file's text", async () => {
    const entry = savedHost();
    const form = served();
    await render(editor(entry, { ...state({}, newDraft(form, NOW)), form: { state: "read", form, at: NOW } }, connected(entry), { focus: "tools.mcp.servers.docs.transport" }).element);
    expect(screen.getByRole("header", { name: "docs" })).toBeTruthy();
    expect(screen.getByTestId("field:tools.mcp.servers.docs.url")).toBeTruthy();
    expect(screen.getByTestId("field:tools.mcp.servers.docs.transport")).toBeTruthy();
    // Its headers, a credential's mapping of texts: never a field, never shown.
    expect(screen.queryByTestId("field:tools.mcp.servers.docs.headers")).toBeNull();
    expect(screen.getByLabelText(/^Headers, Edit original file/)).toBeTruthy();
    expect(screen.getByLabelText(/^servers, Edit original file/)).toBeTruthy();
    expect(screen.queryByText(/redacted/)).toBeNull();
  });

  it("refused by the check: each setting at fault located, a form field shown, any other its file's text", async () => {
    const entry = savedHost();
    const draft = setValue(newDraft(FORM, NOW), FORM, LANGUAGE, "en", NOW);
    const origins = [
      { location: "voice.stt.init_config.language", problem: "does not have the form it takes", file: "configs/profiles/alpha/plugins/foundation/voice/main.yaml", line: 12 },
      { location: "voice.stt.model_size", problem: "is not a setting of this version", file: "configs/profiles/alpha/plugins/foundation/voice/main.yaml", line: 9 },
    ];
    const shown = editor(entry, state({ review: { state: "refused", code: "config_refused", details: { origins }, message: "refused" } }, draft));
    const page = await render(shown.element);
    await fireEvent.press(screen.getByRole("button", { name: "Check changes" }));
    const { editor: _old, connection: _was, ...handlers } = shown.props;
    await page.rerender(editor(entry, state({ review: { state: "refused", code: "config_refused", details: { origins }, message: "refused" } }, draft), connected(entry), handlers).element);
    expect(screen.getByRole("header", { name: "Check this setting" })).toBeTruthy();
    await fireEvent.press(screen.getByLabelText(/^voice\.stt\.model_size, Edit original file/));
    expect(shown.props.onOpenFile).toHaveBeenCalledWith("profiles/alpha/plugins/foundation/voice/main", 9);
    expect(screen.getByLabelText(/^voice\.stt\.init_config\.language, Show setting/)).toBeTruthy();
  });

  it("a file changed meanwhile: each overlap the person's to decide, nothing checked until then", async () => {
    const entry = savedHost();
    const draft: Draft = { ...newDraft(FORM, NOW), conflicts: [{ path: LANGUAGE, mine: { path: LANGUAGE, value: "en", remove: false, base: null }, theirs: "de" }] };
    const shown = editor(entry, state({}, draft));
    await render(shown.element);
    expect(screen.getByRole("button", { name: "Check changes" }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByLabelText(/^Configuration changed/));
    expect(screen.getByRole("header", { name: "Configuration changed" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Keep mine" }));
    expect(shown.props.onDecide).toHaveBeenCalledWith(LANGUAGE, "mine");
  });

  it("leaving with a draft asks: keep editing, keep the draft and leave, or discard it", async () => {
    const entry = savedHost();
    const draft = setValue(newDraft(FORM, NOW), FORM, LANGUAGE, "en", NOW);
    const shown = editor(entry, state({}, draft));
    await render(shown.element);
    await fireEvent.press(screen.getByRole("button", { name: "Back to Setup" }));
    expect(screen.getByRole("header", { name: "Unsaved changes" })).toBeTruthy();
    expect(buttons().filter((label) => ["Keep editing", "Keep draft and leave", "Discard changes"].includes(label))).toEqual(["Keep editing", "Keep draft and leave", "Discard changes"]);
    await fireEvent.press(screen.getByRole("button", { name: "Keep draft and leave" }));
    expect(shown.props.onBack).toHaveBeenCalledTimes(1);
    expect(shown.props.onDiscard).not.toHaveBeenCalled();
  });

  it("an installation under way: how far, the package at hand, and its cancellation the Host's to carry out", async () => {
    const entry = savedHost();
    const installing = operation("setup.install", "running", { phase: "downloading", cancellable: true, progress: { completed: 18_000_000, total: 42_000_000, unit: "bytes", item: "onnxruntime-1.20.whl" } });
    const shown = editor(entry, state({ asked: { step: "accepted", change: "install", operation: installing, stale: false } }));
    await render(shown.element);
    expect(screen.getByText(/18 MB of 42 MB · 43%/)).toBeTruthy();
    expect(screen.getByText(/Current download · onnxruntime-1\.20\.whl/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel installation" }));
    expect(shown.props.onCancel).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an installation counted", { step: "accepted", change: "install", operation: operation("setup.install", "running", { phase: "downloading", progress: { completed: 1, total: 4, unit: "bytes", item: null } }), stale: false }, null, false],
    ["a save followed", { step: "accepted", change: "save", operation: operation("setup.save", "running"), stale: false }, "run", false],
    ["its tracking interrupted", { step: "accepted", change: "save", operation: operation("setup.save", "running"), stale: true }, "interrupted", true],
    ["its result not known", { step: "unknown", change: "save", why: "no_answer", final: false }, "unknown", true],
  ] as const)("review of ad7a96fc: %s: the heading's status mark says so (none beside a count of its own); Check status only where it is not followed", async (_, asked, mark, check) => {
    await render(editor(savedHost(), state({ asked: asked as SetupEditorState["asked"] })).element);
    const marks = screen.queryAllByTestId(/^activity:/, { includeHiddenElements: true }).map((one) => one.props.testID as string);
    expect(marks).toEqual(mark === null ? [] : [`activity:${mark}`]);
    expect(screen.queryAllByRole("button", { name: "Check status" }).length > 0).toBe(check);
  });

  it("a save not known for good: checked again, or let go without being taken for failed", async () => {
    const entry = savedHost();
    const shown = editor(entry, state({ asked: { step: "unknown", change: "save", why: "unsendable", final: true } }));
    await render(shown.element);
    expect(screen.getByText(/Its body is no longer kept on this device/)).toBeTruthy();
    expect(buttons().indexOf("Check status")).toBeLessThan(buttons().indexOf("Stop tracking"));
    await fireEvent.press(screen.getByRole("button", { name: "Stop tracking" }));
    expect(shown.props.onDone).toHaveBeenCalledTimes(1);
  });

  it("saved: what was written, and that the running Avatar needs a restart, never restarted from here", async () => {
    const entry = savedHost();
    const saved = operation("setup.save", "succeeded", { result: { files: [{ name: "profiles/alpha/plugins/foundation/voice/main" }] } });
    const running = connected(entry, { avatar: current(avatarView({ state: "running", run: runOf(), restart_required: true, changed_files: ["profiles/alpha/plugins/foundation/voice/main.yaml"] }), NOW) });
    await render(editor(entry, state({ asked: { step: "ended", change: "save", operation: saved, summary: null } }), running).element);
    expect(screen.getByRole("header", { name: "Changes saved" })).toBeTruthy();
    expect(screen.getByText(/^Restart required/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /restart/i })).toBeNull();
  });

  it("review of 1bae6f9d: a save refused as the Host stops keeps the draft and is reviewed in the editor once a new check verified the same Host", async () => {
    const entry = savedHost();
    const refused = state({ asked: { step: "refused", change: "save", code: "host_stopping", details: null } });
    const shown = editor(entry, refused);
    const page = await render(shown.element);
    expect(screen.getByText("Save alpha: Stopping or restarting")).toBeTruthy();
    expect(screen.getByText("Your changes: Kept on this device")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    expect(screen.getByText(`Reconnecting to ${entry.name}`)).toBeTruthy();
    await page.rerender(editor(entry, refused, checkEnded(entry, 2), { onDone: shown.props.onDone }).element);
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(shown.props.onDone).toHaveBeenCalled();
    expect(shown.props.onSave).not.toHaveBeenCalled();
  });

  it("review of 154e78a3 (MReview): an installation refused as the Host stops is reviewed with its choices restored, then the latest plan read before anything is installed", async () => {
    const entry = savedHost();
    const draft = setValue(newDraft(FORM, NOW), FORM, LANGUAGE, "en", NOW);
    const parts = { installs: true, parts: [], environment: null };
    const refused = state({ asked: { step: "refused", change: "install", code: "host_stopping", details: null }, parts, form: { state: "read", form: { ...FORM, installs: true }, at: NOW } }, draft);
    const shown = editor(entry, refused);
    const page = await render(shown.element);
    expect(screen.getByText("Install for alpha: Stopping or restarting")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    await page.rerender(editor(entry, refused, checkEnded(entry, 2), { onDone: shown.props.onDone, onPlan: shown.props.onPlan, onInstall: shown.props.onInstall }).element);
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(shown.props.onDone).toHaveBeenCalledTimes(1);

    // Its request let go: the choices restored, nothing installed, the latest plan asked for.
    const restored = state({ parts, form: { state: "read", form: { ...FORM, installs: true }, at: NOW } }, draft);
    await page.rerender(editor(entry, restored, checkEnded(entry, 2), { onDone: shown.props.onDone, onPlan: shown.props.onPlan, onInstall: shown.props.onInstall }).element);
    expect(screen.getAllByRole("header", { name: "Review installation" }).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Restored selection, alpha · 1 change")).toBeTruthy();
    expect(screen.getByLabelText(`${entry.name}, Read the latest plan first`)).toBeTruthy();
    expect(screen.getByLabelText("Before installation, Check download, free space and impact")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Install packages" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "View current plan" }));
    expect(shown.props.onPlan).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Install packages" }).props.accessibilityState?.disabled).toBe(true); // Until it is read
    expect(shown.props.onInstall).not.toHaveBeenCalled();

    // The same, in Chinese, with no English left.
    const given = [...FORM.files.map((file) => file.name), ...FORM.parts.flatMap((part) => [part.title, part.location, ...part.offered.map((one) => one.name)]), entry.name, "alpha"];
    await page.rerender(zh(editor(entry, refused, checkEnded(entry, 2), { onDone: shown.props.onDone }).element));
    await fireEvent.press(screen.getByRole("button", { name: "重新连接" }));
    await page.rerender(zh(editor(entry, refused, checkEnded(entry, 3), { onDone: shown.props.onDone }).element));
    await fireEvent.press(screen.getByRole("button", { name: "查看请求" }));
    await page.rerender(zh(editor(entry, restored, checkEnded(entry, 3), { onDone: shown.props.onDone }).element));
    expect(screen.getAllByRole("header", { name: "核对安装" }).length).toBeGreaterThan(0);
    expect(englishShown(given)).toEqual([]);
  });

  it("in Chinese, with no English left: the overview, the check, an installation and a save not known", async () => {
    const entry = savedHost();
    const draft = setValue(newDraft(FORM, NOW), FORM, LANGUAGE, "en", NOW);
    const given = [...FORM.files.map((file) => file.name), ...FORM.parts.flatMap((part) => [part.title, part.location, ...part.offered.map((one) => one.name)])];
    const page = await render(zh(editor(entry, state({}, draft)).element));
    expect(screen.getByRole("button", { name: "校验修改" })).toBeTruthy();
    expect(englishShown(given)).toEqual([]);
    await page.rerender(zh(editor(entry, state({ asked: { step: "unknown", change: "save", why: "no_answer", final: false } })).element));
    expect(screen.getByRole("button", { name: "查询状态" })).toBeTruthy();
    expect(englishShown(given)).toEqual([]);
  });
});

function fileProps(entry: HostEntry, change: Partial<OriginalFileProps> = {}): OriginalFileProps {
  return {
    entry,
    connection: connected(entry),
    now: NOW,
    client: MOBILE,
    problem: null,
    onRetry: jest.fn(),
    name: "profiles/alpha/plugins/foundation/context/main",
    line: null,
    state: { read: { state: "reading" }, edited: null, kept: "kept", merge: null, merged: false, asked: { step: "idle" } },
    onEdit: jest.fn(),
    onDecide: jest.fn(),
    onDiscard: jest.fn(),
    onSave: jest.fn(),
    onRead: jest.fn(),
    onCheckAsked: jest.fn(),
    onDone: jest.fn(),
    onReconnect: jest.fn(),
    onBack: jest.fn(),
    onForm: jest.fn(),
    ...change,
  };
}

describe("a file's text", () => {
  it("holding a credential's value: shown masked, why, and where to repair it; never a save", async () => {
    const entry = savedHost();
    const file = { kind: "profiles" as const, name: "alpha/plugins/foundation/context/main", revision: `sha256:${"3".repeat(64)}`, text: "plugin: default\napi_key: '[redacted]'\n", editable: false, problem: "It holds a credential's value: store it instead" };
    const props = fileProps(entry, { line: 2, state: { read: { state: "read", file, at: NOW }, edited: null, kept: "kept", merge: null, merged: false, asked: { step: "idle" } } });
    await render(<OriginalFileScreen {...props} />);
    expect(screen.getByText(/^Shown with values hidden · It holds a credential's value/)).toBeTruthy();
    expect(screen.getByText(/The configuration may still load and start\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save text" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Fix in form" }));
    expect(props.onForm).toHaveBeenCalledTimes(1);
  });

  it("shown as it is: saved once edited, over its revision", async () => {
    const entry = savedHost();
    const file = { kind: "profiles" as const, name: "alpha/plugins/foundation/context/main", revision: `sha256:${"3".repeat(64)}`, text: "plugin: default\n", editable: true, problem: null };
    const props = fileProps(entry, { state: { read: { state: "read", file, at: NOW }, edited: null, kept: "kept", merge: null, merged: false, asked: { step: "idle" } } });
    const page = await render(<OriginalFileScreen {...props} />);
    expect(screen.getByRole("button", { name: "Save text" }).props.accessibilityState.disabled).toBe(true);
    await page.rerender(<OriginalFileScreen {...props} state={{ read: { state: "read", file, at: NOW }, edited: { text: "plugin: default\n# mine\n", base: { revision: file.revision, text: file.text } }, kept: "kept", merge: null, merged: false, asked: { step: "idle" } }} />);
    await fireEvent.press(screen.getByRole("button", { name: "Save text" }));
    expect(props.onSave).toHaveBeenCalledTimes(1);
  });
});

describe("a file's text refused as the Host stops", () => {
  it("review of 1bae6f9d: its save is reviewed here once a new check verified the same Host, the text kept, never resent", async () => {
    const entry = savedHost();
    const file = { kind: "profiles" as const, name: "alpha/plugins/foundation/context/main", revision: `sha256:${"3".repeat(64)}`, text: "plugin: default\n", editable: true, problem: null };
    const asked = { step: "refused" as const, change: "write" as const, code: "host_stopping", details: null };
    const refused = fileProps(entry, { state: { read: { state: "read", file, at: NOW }, edited: { text: "plugin: other\n", base: { revision: file.revision, text: file.text } }, kept: "kept", merge: null, merged: false, asked } });
    const page = await render(<OriginalFileScreen {...refused} />);
    expect(screen.getByText("Your text: Kept on this device")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    await page.rerender(<OriginalFileScreen {...refused} connection={checkEnded(entry, 2)} />);
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(refused.onDone).toHaveBeenCalled();
    expect(refused.onSave).not.toHaveBeenCalled();
  });
});

describe("a file's text saved while it was edited, or its save told ended", () => {
  const file = { kind: "profiles" as const, name: "alpha/plugins/foundation/context/main", revision: `sha256:${"4".repeat(64)}`, text: "plugin: default\nlanguage: de\n", editable: true, problem: null };
  it("leaves each overlap to the person, and says a save told ended only as the Host keeps it as its end", async () => {
    const entry = savedHost();
    const merge = { theirs: { revision: file.revision, text: file.text }, chunks: [{ kind: "same" as const, lines: ["plugin: default"] }, { kind: "conflict" as const, base: ["language: zh"], mine: ["language: en"], theirs: ["language: de"] }], choices: [null] };
    const edited = { text: "plugin: default\nlanguage: en\n", base: { revision: `sha256:${"3".repeat(64)}`, text: "plugin: default\nlanguage: zh\n" } };
    const props = fileProps(entry, { state: { read: { state: "read", file, at: NOW }, edited, kept: "kept", merge, merged: false, asked: { step: "idle" } } });
    const page = await render(<OriginalFileScreen {...props} />);
    expect(screen.getByText("Overlap 1 of 1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save text" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Keep your edit" }));
    expect(props.onDecide).toHaveBeenCalledWith(0, "mine");

    const summary = { id: "op1", kind: "config.write" as const, state: "succeeded" as const, error: null, key: "k", requested_by: null, created_at: "", ended_at: "" };
    await page.rerender(<OriginalFileScreen {...props} state={{ read: { state: "read", file, at: NOW }, edited: null, kept: "kept", merge: null, merged: false, asked: { step: "ended", change: "write", operation: null, summary } }} />);
    expect(screen.getByText("Text saved")).toBeTruthy();
    expect(screen.queryByText("Changes not saved")).toBeNull();
    await page.rerender(<OriginalFileScreen {...props} state={{ read: { state: "read", file, at: NOW }, edited, kept: "kept", merge: null, merged: false, asked: { step: "ended", change: "write", operation: null, summary: { ...summary, state: "interrupted" } } }} />);
    expect(screen.getByText("Save interrupted")).toBeTruthy();
  });
});

function repairProps(entry: HostEntry, upgrade: LastUpgrade | null, change: Partial<RepairState> = {}): RepairProps {
  return {
    entry,
    connection: connected(entry),
    now: NOW,
    client: MOBILE,
    problem: null,
    onRetry: jest.fn(),
    state: { upgrade: { state: "read", upgrade, problem: null, at: NOW }, checks: {}, asked: { step: "idle" }, ...change },
    onRead: jest.fn(),
    onCheck: jest.fn(),
    onCheckAsked: jest.fn(),
    onDone: jest.fn(),
    onReconnect: jest.fn(),
    onForm: jest.fn(),
    onFile: jest.fn(),
    onAvatar: jest.fn(),
    onBack: jest.fn(),
  };
}

const PROBLEM = { location: "voice.stt.init_config.model", problem: "is not one of the values it takes", section: "voice", part: "Voice", file: "configs/profiles/studio/plugins/foundation/voice/main.yaml", line: 12 };
const UPGRADE: LastUpgrade = { state: "upgraded", at: "2026-12-28T10:00:00+00:00", previous: "0.6.9-a", target: "0.7.0-b", current: "0.7.0-b", checked: true, repair: [{ bundle: "studio", problems: [PROBLEM], detail: "error" }], unchecked: [], failure: null };

describe("the repair after an update", () => {
  it.each(SIZES)("at %i points, text ×%i: updated with a bundle to repair, each setting at fault located, opened in the form or its file", async (width, scale) => {
    mockSize.width = width;
    mockSize.scale = scale;
    const entry = savedHost();
    const props = repairProps(entry, UPGRADE);
    await render(<RepairScreen {...props} />);
    expect(screen.getByText("Updated · Repair needed")).toBeTruthy();
    expect(screen.getByText("0.6.9-a → 0.7.0-b")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Fix in form"));
    expect(props.onForm).toHaveBeenCalledWith("studio", "voice.stt.init_config.model");
    await fireEvent.press(screen.getByLabelText("Edit original file"));
    expect(props.onFile).toHaveBeenCalledWith("studio", "profiles/studio/plugins/foundation/voice/main", 12);
    await fireEvent.press(screen.getByRole("button", { name: "Check again" }));
    expect(props.onCheck).toHaveBeenCalledWith("studio");
  });

  it("pending, failed and none, each as the Host keeps it; a bundle passes only once its check here says so", async () => {
    const entry = savedHost();
    const page = await render(<RepairScreen {...repairProps(entry, { ...UPGRADE, state: "pending", current: "0.6.9-a" })} />);
    expect(screen.getByText("Update pending")).toBeTruthy();
    expect(screen.getByText(/run the same update command on the Host to continue/)).toBeTruthy();
    await page.rerender(<RepairScreen {...repairProps(entry, { ...UPGRADE, state: "failed", repair: [], failure: "Cannot get the package" })} />);
    expect(screen.getByText("Update failed")).toBeTruthy();
    expect(screen.getByText("Cannot get the package")).toBeTruthy();
    await page.rerender(<RepairScreen {...repairProps(entry, null)} />);
    expect(screen.getByText("No update is recorded on this Host.")).toBeTruthy();
    const passed = repairProps(entry, UPGRADE, { checks: { studio: { state: "passed" } } });
    await page.rerender(<RepairScreen {...passed} />);
    expect(screen.getByText("Configuration passed")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Go to Avatar"));
    expect(passed.onAvatar).toHaveBeenCalledTimes(1);
  });

  it("review of 1bae6f9d: a check refused as the Host stops is let go and checked again here once a new check verified the same Host", async () => {
    const entry = savedHost();
    const refused = repairProps(entry, UPGRADE, { asked: { step: "refused", change: "check", code: "host_stopping", details: null } });
    const page = await render(<RepairScreen {...refused} />);
    expect(screen.getByText("Check configuration: Stopping or restarting")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    await page.rerender(<RepairScreen {...refused} connection={checkEnded(entry, 2)} />);
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(refused.onDone).toHaveBeenCalled();
    expect(refused.onCheck).not.toHaveBeenCalled();
  });

  it("in Chinese, with no English left", async () => {
    const entry = savedHost();
    await render(zh(<RepairScreen {...repairProps(entry, UPGRADE)} />));
    expect(screen.getByText("已更新，配置待修复")).toBeTruthy();
    expect(englishShown(["studio", "Voice", PROBLEM.location, PROBLEM.problem, PROBLEM.file, "0.6.9-a → 0.7.0-b"])).toEqual([]);
  });
});
