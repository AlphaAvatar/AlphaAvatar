/**
 * The shared picker (review of ad7a96fc; the handoff's §10): one field's value chosen in a panel
 * over the page. Browsing, Close, Esc, a press outside or Back change nothing; choosing writes
 * that field alone, once; a model by its provider first, written with it; a value typed is written
 * only once used; a list being read, not read, empty, or matching nothing is said as such, and
 * none changes the value; an option unavailable is never chosen.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";
import { Dimensions, StyleSheet } from "react-native";

import { PickerField, type PickLevel, type PickList } from "../../src/components/controls/picker";
import { TextProvider } from "../../src/i18n";
import type { TaskModel } from "../../src/protocol";
import { TaskModelEditor } from "../../src/screens/settings/hosts/host/setup/edit/fields";

jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const SHOWN = { purpose: {}, title: {}, use: {} };
const providers = [
  { name: "openai", title: "OpenAI", models: ["gpt-5", "gpt-5-mini"], server: false },
  { name: "anthropic", title: "Anthropic", models: ["claude-opus-5-6", "claude-sonnet-5-6"], server: false },
  { name: "empty", title: "Nobody", models: [], server: false },
];
const task = (path: string[]): TaskModel => ({ kind: "llm", path, provider: "openai", model: "gpt-5", providers, key_path: [...path, "key"], server_path: [...path, "server"], server: null, shown: SHOWN });

/** Two fields, each its own editor over one draft (the main model and Memory's). */
function Draft({ writes }: { readonly writes: string[] }) {
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const valueOf = (path: readonly string[]) => draft[path.join(".")];
  const onSet = (path: readonly string[], value: unknown) => {
    writes.push(`${path.join(".")}=${String(value)}`);
    setDraft((before) => ({ ...before, [path.join(".")]: value }));
  };
  return (
    <TextProvider language="en" system="en">
      <TaskModelEditor model={task(["loop", "model"])} label="Main model" valueOf={valueOf} onSet={onSet} />
      <TaskModelEditor model={task(["memory", "model"])} label="Memory model" valueOf={valueOf} onSet={onSet} />
    </TextProvider>
  );
}

const press = (name: string) => act(async () => fireEvent.press(screen.getByLabelText(name)));
const radio = (name: string) => act(async () => fireEvent.press(screen.getByRole("radio", { name })));
const panel = () => screen.queryByTestId("picker-panel");
const checkedOf = () => screen.queryAllByRole("radio").filter((one) => one.props.accessibilityState?.checked === true).map((one) => one.props.accessibilityLabel as string);

describe("a task's provider and model, in the shared picker", () => {
  it("a provider opens its models, nothing written; a model chosen writes provider and model together, for its own field alone, and closes", async () => {
    const writes: string[] = [];
    await render(<Draft writes={writes} />);
    await press("Memory model, OpenAI · gpt-5");
    expect(checkedOf()).toEqual(["OpenAI"]); // Its own providers, its value checked
    await radio("Anthropic");
    expect(writes).toEqual([]); // Opened only
    expect(screen.getByRole("header", { name: "Anthropic models" })).toBeTruthy();
    await radio("claude-opus-5-6");
    expect(writes).toEqual(["memory.model.provider=anthropic", "memory.model.model=claude-opus-5-6"]);
    expect(panel()).toBeNull();
    expect(screen.getByLabelText("Memory model, Anthropic · claude-opus-5-6")).toBeTruthy();
    expect(screen.getByLabelText("Main model, OpenAI · gpt-5")).toBeTruthy(); // The other field as it was
  });

  it.each([
    ["Close", () => press("Close")],
    ["a press outside it", () => act(async () => fireEvent.press(screen.getByTestId("picker-outside", { includeHiddenElements: true })))],
    ["Esc", () => act(async () => fireEvent(screen.getByTestId("picker-panel"), "keyDown", { nativeEvent: { key: "Escape" } }))],
  ])("browsed, then left by %s: nothing written, and opened again it starts from the field's own value", async (_, leave) => {
    const writes: string[] = [];
    await render(<Draft writes={writes} />);
    await press("Main model, OpenAI · gpt-5");
    await radio("Anthropic");
    await leave();
    expect(panel()).toBeNull();
    await press("Main model, OpenAI · gpt-5");
    expect(screen.getByRole("header", { name: "Provider" })).toBeTruthy();
    expect(checkedOf()).toEqual(["OpenAI"]);
    expect(writes).toEqual([]);
  });

  it("Back returns a level, nothing written; a provider offering no model says so and goes back", async () => {
    const writes: string[] = [];
    await render(<Draft writes={writes} />);
    await press("Main model, OpenAI · gpt-5");
    await radio("Nobody");
    expect(screen.getByText("Nobody offers no model here. Choose another provider.")).toBeTruthy();
    await act(async () => fireEvent.press(screen.getAllByLabelText("Back").at(-1)!));
    expect(screen.getByRole("header", { name: "Provider" })).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it("a model of one's own: typed, written only once used; closed before, dropped", async () => {
    const writes: string[] = [];
    await render(<Draft writes={writes} />);
    await press("Main model, OpenAI · gpt-5");
    await radio("OpenAI");
    await act(async () => fireEvent.changeText(screen.getByLabelText("Another model"), "gpt-5-nano"));
    expect(writes).toEqual([]);
    await press("Close");
    expect(writes).toEqual([]);
    await press("Main model, OpenAI · gpt-5");
    await radio("OpenAI");
    await act(async () => fireEvent.changeText(screen.getByLabelText("Another model"), "gpt-5-nano"));
    await press("Use");
    expect(writes).toEqual(["loop.model.model=gpt-5-nano"]);
    expect(screen.getByLabelText("Main model, OpenAI · gpt-5-nano")).toBeTruthy();
  });
});

/** A picker over one list, as a field of its own writes it. */
function One({ list, writes, kept, chosen = null, custom = false }: { readonly list: PickList; readonly writes: string[]; readonly kept?: string; readonly chosen?: string | null; readonly custom?: boolean }) {
  const level: PickLevel = {
    key: "voice",
    title: "Voice",
    list,
    chosen,
    ...(kept === undefined ? {} : { kept }),
    empty: "No voice is offered.",
    onPick: (id, close) => (writes.push(id), close()),
    ...(custom ? { custom: { label: "Another voice", initial: "", problem: () => null, onUse: (text: string, close: () => void) => (writes.push(text), close()) } } : {}),
  };
  return (
    <TextProvider language="en" system="en">
      <PickerField label="Voice" value={kept ?? chosen ?? "Not set"} levels={[level]} />
    </TextProvider>
  );
}

const voices = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `voice-${index}`, label: `Voice ${String.fromCharCode(65 + index)}` }));

describe("the shared picker's lists", () => {
  it("a long list searched: typing filters it; nothing matching says so, the query kept, and Clear search gives the list back; searching writes nothing", async () => {
    const writes: string[] = [];
    await render(<One list={{ state: "ready", options: voices(10) }} writes={writes} chosen="voice-0" />);
    await press("Voice, voice-0");
    await act(async () => fireEvent.changeText(screen.getByLabelText("Search"), "voice c"));
    expect(screen.getAllByRole("radio").map((one) => one.props.accessibilityLabel)).toEqual(["Voice C"]);
    await act(async () => fireEvent.changeText(screen.getByLabelText("Search"), "nobody"));
    expect(screen.getByText("Nothing matches “nobody”.")).toBeTruthy();
    expect(screen.getByLabelText("Search").props.value).toBe("nobody");
    await press("Clear search");
    expect(screen.getAllByRole("radio")).toHaveLength(10);
    expect(writes).toEqual([]);
  });

  it("being read, or not read: said so, the field kept; Read again reads the list alone, nothing written", async () => {
    const writes: string[] = [];
    const retry = jest.fn();
    const view = await render(<One list={{ state: "loading" }} writes={writes} chosen="voice-1" />);
    await press("Voice, voice-1");
    expect(screen.getByText("Reading the options…")).toBeTruthy();
    expect(screen.queryAllByRole("radio")).toEqual([]);
    await view.rerender(<One list={{ state: "failed", retry }} writes={writes} chosen="voice-1" />);
    expect(screen.getByText("The options couldn’t be read. Nothing was changed.")).toBeTruthy();
    await press("Read again");
    expect(retry).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
    expect(screen.getByLabelText("Voice, voice-1")).toBeTruthy();
  });

  it("read empty: never taken for not read; an option unavailable says why and is never chosen; the value no longer offered kept until another is chosen", async () => {
    const writes: string[] = [];
    const view = await render(<One list={{ state: "ready", options: [] }} writes={writes} />);
    await press("Voice, Not set");
    expect(screen.getByText("No voice is offered.")).toBeTruthy();
    await press("Close");
    await view.rerender(<One list={{ state: "ready", options: [{ id: "a", label: "Alloy" }, { id: "b", label: "Breeze", unavailable: "Needs a newer Host" }] }} writes={writes} kept="retired-voice" />);
    await press("Voice, retired-voice");
    expect(checkedOf()).toEqual(["retired-voice · no longer offered, Kept as it is until you choose another."]);
    const breeze = screen.getByRole("radio", { name: "Breeze, Unavailable · Needs a newer Host" });
    expect(breeze.props.accessibilityState).toMatchObject({ disabled: true });
    await act(async () => fireEvent.press(breeze));
    expect(writes).toEqual([]);
    await radio("Alloy");
    expect(writes).toEqual(["a"]);
  });

  it("a value of one's own typed is never written as it is typed: only once used", async () => {
    const writes: string[] = [];
    await render(<One list={{ state: "ready", options: voices(2) }} writes={writes} custom />);
    await press("Voice, Not set");
    await act(async () => fireEvent.changeText(screen.getByLabelText("Another voice"), "my-voice"));
    expect(writes).toEqual([]);
    await act(async () => fireEvent(screen.getByLabelText("Another voice"), "submitEditing"));
    expect(writes).toEqual(["my-voice"]);
    expect(panel()).toBeNull();
  });

  it.each([
    ["a laptop", 1440, 900, 424, 44],
    ["a phone", 390, 844, 354, 48],
    ["a phone at 320", 320, 640, 288, 48],
  ])("its size on %s: at most its width, inside the window, rows tall enough to press", async (_, width, height, panelWidth, rowHeight) => {
    Dimensions.set({ window: { width, height, scale: 2, fontScale: 1 }, screen: { width, height, scale: 2, fontScale: 1 } });
    await render(<One list={{ state: "ready", options: voices(3) }} writes={[]} />);
    await press("Voice, Not set");
    const shown = StyleSheet.flatten(screen.getByTestId("picker-panel").props.style);
    expect(shown.width).toBe(panelWidth);
    expect(shown.left).toBeGreaterThanOrEqual(16);
    expect(shown.left + shown.width).toBeLessThanOrEqual(width - 16);
    expect(StyleSheet.flatten(screen.getAllByRole("radio")[0]!.props.style).minHeight).toBeGreaterThanOrEqual(rowHeight);
  });
});
