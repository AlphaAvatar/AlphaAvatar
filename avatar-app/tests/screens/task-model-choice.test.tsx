/**
 * The shared picker (reviews of ad7a96fc and fcbc9198; the handoff's §10 and §12): one field's
 * value chosen in a panel over the page. Browsing, Cancel, Esc or a press outside change nothing;
 * choosing writes that field alone, once; a model by its provider first, written with it; a value
 * of one's own, and a server of one's own, typed in an edit panel and written only by Use this
 * value (never as typed, as a field is left or as the panel closes); a list being read, not read,
 * empty, matching nothing, a value no longer offered, or a field above it not chosen yet, each
 * said as such; an option unavailable never chosen.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";
import { Dimensions, Keyboard, StyleSheet } from "react-native";

import { PickerField, type PickLevel, type PickList } from "../../src/components/controls/picker";
import { TextProvider } from "../../src/i18n";
import type { ServerSetting, TaskModel } from "../../src/protocol";
import { ServerEditor, TaskModelEditor, type TaskPart } from "../../src/screens/settings/hosts/host/setup/edit/fields";

jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const SHOWN = { purpose: {}, title: {}, use: {} };
const providers = [
  { name: "openai", title: "OpenAI", models: ["gpt-5", "gpt-5-mini"], server: true },
  { name: "anthropic", title: "Anthropic", models: ["claude-opus-5-6", "claude-sonnet-5-6"], server: false },
  { name: "empty", title: "Nobody", models: [], server: false },
];
const task = (path: string[], provider = "openai"): TaskModel => ({ kind: "llm", path, provider, model: "gpt-5", providers, key_path: [...path, "key"], server_path: [...path, "server"], server: null, shown: SHOWN });

/** One draft, its fields each their own editor (the main model and Memory's, or one task's
 * provider and model as two fields). */
function Draft({ writes, fields }: { readonly writes: string[]; readonly fields: readonly { readonly model: TaskModel; readonly label?: string; readonly part?: TaskPart }[] }) {
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const valueOf = (path: readonly string[]) => draft[path.join(".")];
  const onSet = (path: readonly string[], value: unknown) => {
    writes.push(`${path.join(".")}=${String(value)}`);
    setDraft((before) => ({ ...before, [path.join(".")]: value }));
  };
  return (
    <TextProvider language="en" system="en">
      {fields.map((field) => (
        <TaskModelEditor key={`${field.model.path.join(".")}:${field.part ?? "both"}`} model={field.model} label={field.label} part={field.part} valueOf={valueOf} onSet={onSet} />
      ))}
    </TextProvider>
  );
}

const TWO = [{ model: task(["loop", "model"]), label: "Main model" }, { model: task(["memory", "model"]), label: "Memory model" }];
const press = (name: string) => act(async () => fireEvent.press(screen.getByLabelText(name)));
const radio = (name: string) => act(async () => fireEvent.press(screen.getByRole("radio", { name })));
const panel = () => screen.queryByTestId("picker-panel");
const header = () => screen.getAllByRole("header").map((one) => one.props.children as string).at(-1);
const checkedOf = () => screen.queryAllByRole("radio").filter((one) => one.props.accessibilityState?.checked === true).map((one) => one.props.accessibilityLabel as string);
const type = (label: string, text: string) => act(async () => fireEvent.changeText(screen.getByLabelText(label), text));

describe("a task's provider and model, in the shared picker", () => {
  it("a provider opens its models, nothing written; a model chosen writes provider and model together, for its own field alone, and closes", async () => {
    const writes: string[] = [];
    await render(<Draft writes={writes} fields={TWO} />);
    await press("Memory model, OpenAI · gpt-5");
    expect(checkedOf()).toEqual(["OpenAI"]);
    await radio("Anthropic");
    expect(writes).toEqual([]); // Opened only
    expect(header()).toBe("Anthropic");
    await radio("claude-opus-5-6");
    expect(writes).toEqual(["memory.model.provider=anthropic", "memory.model.model=claude-opus-5-6"]);
    expect(panel()).toBeNull();
    expect(screen.getByLabelText("Main model, OpenAI · gpt-5")).toBeTruthy(); // The other field as it was
  });

  it.each([
    ["Cancel", () => press("Cancel")],
    ["a press outside it", () => act(async () => fireEvent.press(screen.getByTestId("picker-outside", { includeHiddenElements: true })))],
    ["Esc", () => act(async () => fireEvent(screen.getByTestId("picker-panel"), "keyDown", { nativeEvent: { key: "Escape" } }))],
  ])("browsed, then left by %s: nothing written, and opened again it starts from the field's own value", async (_, leave) => {
    const writes: string[] = [];
    await render(<Draft writes={writes} fields={TWO} />);
    await press("Main model, OpenAI · gpt-5");
    await radio("Anthropic");
    await leave();
    expect(panel()).toBeNull();
    await press("Main model, OpenAI · gpt-5");
    expect(header()).toBe("Provider");
    expect(checkedOf()).toEqual(["OpenAI"]);
    expect(writes).toEqual([]);
  });

  it("a provider offering no model says so, its way on back to the providers; nothing written", async () => {
    const writes: string[] = [];
    await render(<Draft writes={writes} fields={TWO} />);
    await press("Main model, OpenAI · gpt-5");
    await radio("Nobody");
    expect(screen.getByText("This provider offers no model here yet.")).toBeTruthy();
    await press("Choose provider");
    expect(header()).toBe("Provider");
    expect(writes).toEqual([]);
  });

  it("a model of one's own: typed in its edit panel, never written as typed or as the panel closes; written by Use this value", async () => {
    const writes: string[] = [];
    await render(<Draft writes={writes} fields={TWO} />);
    await press("Main model, OpenAI · gpt-5");
    await radio("OpenAI");
    await press("Custom input");
    expect(header()).toBe("Custom input");
    await type("Model name", "gpt-5-nano");
    await act(async () => fireEvent(screen.getByLabelText("Model name"), "blur"));
    expect(writes).toEqual([]); // Typed and left: nothing
    await press("Cancel");
    expect(writes).toEqual([]);
    await press("Main model, OpenAI · gpt-5");
    await radio("OpenAI");
    await press("Custom input");
    await press("Use this value");
    expect(screen.getByText("Enter a value.")).toBeTruthy(); // Required: nothing written
    await type("Model name", "gpt-5-nano");
    await press("Use this value");
    expect(writes).toEqual(["loop.model.model=gpt-5-nano"]);
    expect(screen.getByLabelText("Main model, OpenAI · gpt-5-nano")).toBeTruthy();
  });

  it("a server of one's own, chosen among the providers: its address, model and key's variable typed and used together, only by Use this value; a provider's model chosen afterwards goes back to its service", async () => {
    const writes: string[] = [];
    await render(<Draft writes={writes} fields={TWO} />);
    await press("Main model, OpenAI · gpt-5");
    await press("Own server");
    expect(header()).toBe("Own server");
    await type("Server address", "https://llm.example");
    await type("Model name", "local-70b");
    await type("Variable holding its key", "LOCAL_KEY");
    await act(async () => fireEvent.press(screen.getByTestId("picker-outside", { includeHiddenElements: true })));
    expect(writes).toEqual([]); // Closed: nothing
    await press("Main model, OpenAI · gpt-5");
    await press("Own server");
    await type("Server address", "ftp://llm.example");
    await type("Model name", "local-70b");
    await type("Variable holding its key", "LOCAL_KEY");
    await press("Use this value");
    expect(writes).toEqual([]); // Not an address it takes
    await type("Server address", "https://llm.example");
    await press("Use this value");
    expect(writes).toEqual(["loop.model.server=https://llm.example", "loop.model.model=local-70b", "loop.model.key=LOCAL_KEY"]);
    const field = "Main model, Own server · https://llm.example · local-70b";
    expect(screen.getByLabelText(field)).toBeTruthy();
    writes.length = 0;
    await press(field);
    await radio("OpenAI");
    await radio("gpt-5-mini");
    expect(writes).toEqual(["loop.model.model=gpt-5-mini", "loop.model.server=null"]); // Its provider's service again, as chosen
  });

  it("as two fields, the model's lists its provider's models; a provider not offered: choose a provider first, there, nothing written until a model is chosen", async () => {
    const writes: string[] = [];
    const model = task(["loop", "model"], "retired");
    await render(<Draft writes={writes} fields={[{ model, part: "provider" }, { model, part: "model" }]} />);
    await press("Model, gpt-5");
    expect(screen.getByText("Choose a provider first.")).toBeTruthy();
    expect(screen.queryAllByRole("radio")).toEqual([]);
    await press("Choose provider");
    expect(header()).toBe("Provider");
    await radio("Anthropic");
    await radio("claude-sonnet-5-6");
    expect(writes).toEqual(["loop.model.provider=anthropic", "loop.model.model=claude-sonnet-5-6"]);
    await press("Provider, Anthropic"); // The provider's own field: its value, as now written
    expect(checkedOf()).toEqual(["Anthropic"]);
  });

  it("the provider's field over a provider no longer offered: said so first, chosen again only as asked", async () => {
    const writes: string[] = [];
    const model = task(["loop", "model"], "retired");
    await render(<Draft writes={writes} fields={[{ model, part: "provider" }]} />);
    await press("Provider, retired");
    expect(screen.getByText("“retired” is no longer available. Choose again.")).toBeTruthy();
    await press("Choose again");
    expect(screen.getAllByRole("radio").map((one) => one.props.accessibilityLabel)).toEqual(["OpenAI", "Anthropic", "Nobody"]);
    expect(writes).toEqual([]);
  });
});

describe("a server setting of one's own", () => {
  const setting: ServerSetting = { kind: "server", path: ["voice", "stt", "server"], key_path: ["voice", "stt", "key"], of: "openai", remote_https: true, value: "https://old.example", shown: SHOWN };

  function Server({ writes }: { readonly writes: string[] }) {
    const [draft, setDraft] = useState<Record<string, unknown>>({ "voice.stt.key": "STT_KEY" });
    const onSet = (path: readonly string[], value: unknown) => {
      writes.push(`${path.join(".")}=${String(value)}`);
      setDraft((before) => ({ ...before, [path.join(".")]: value }));
    };
    return (
      <TextProvider language="en" system="en">
        <ServerEditor setting={setting} label="Recognition server" value={draft["voice.stt.server"]} keyValue={draft["voice.stt.key"]} onSet={onSet} />
      </TextProvider>
    );
  }

  it("going back to the provider's service is a choice like any other, never a switch that clears it on its own; its address edited only by Use this value", async () => {
    const writes: string[] = [];
    await render(<Server writes={writes} />);
    await press("Recognition server, Own server · https://old.example");
    await press("Own server");
    expect(screen.getByLabelText("Server address").props.value).toBe("https://old.example");
    await type("Server address", "http://remote.example"); // Another machine: https only
    await press("Use this value");
    expect(writes).toEqual([]);
    await press("Cancel");
    await press("Recognition server, Own server · https://old.example");
    await radio("Provider service");
    expect(writes).toEqual(["voice.stt.server=null"]);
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
    ...(custom ? { editors: [{ key: "custom", row: "Custom input", title: "Custom input", fields: [{ key: "value", label: "Another voice", initial: "", required: true, problem: () => null }], onUse: (values: Readonly<Record<string, string>>, close: () => void) => (writes.push(values.value!), close()) }] } : {}),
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
    await type("Search", "voice c");
    expect(screen.getAllByRole("radio").map((one) => one.props.accessibilityLabel)).toEqual(["Voice C"]);
    await type("Search", "nobody");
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
    expect(screen.getByText("Reading the list…")).toBeTruthy();
    expect(screen.queryAllByRole("radio")).toEqual([]);
    await view.rerender(<One list={{ state: "failed", retry }} writes={writes} chosen="voice-1" />);
    expect(screen.getByText("The list couldn’t be read. Your choice is kept.")).toBeTruthy();
    await press("Read again");
    expect(retry).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
  });

  it("read empty: never taken for not read; an option unavailable says why and is never chosen", async () => {
    const writes: string[] = [];
    const view = await render(<One list={{ state: "ready", options: [] }} writes={writes} />);
    await press("Voice, Not set");
    expect(screen.getByText("No voice is offered.")).toBeTruthy();
    await press("Cancel");
    await view.rerender(<One list={{ state: "ready", options: [{ id: "a", label: "Alloy" }, { id: "b", label: "Breeze", unavailable: "Needs a newer Host" }] }} writes={writes} />);
    await press("Voice, Not set");
    const breeze = screen.getByRole("radio", { name: "Breeze, Unavailable · Needs a newer Host" });
    expect(breeze.props.accessibilityState).toMatchObject({ disabled: true });
    await act(async () => fireEvent.press(breeze));
    expect(writes).toEqual([]);
    await radio("Alloy");
    expect(writes).toEqual(["a"]);
  });

  it("Return in an edit panel's last field uses it, as its button does", async () => {
    const writes: string[] = [];
    await render(<One list={{ state: "ready", options: voices(2) }} writes={writes} custom />);
    await press("Voice, Not set");
    await press("Custom input");
    await type("Another voice", "my-voice");
    expect(writes).toEqual([]);
    await act(async () => fireEvent(screen.getByLabelText("Another voice"), "submitEditing"));
    expect(writes).toEqual(["my-voice"]);
    expect(panel()).toBeNull();
  });

  it("a phone's keyboard shown: the panel sits over it, its height left free, its actions still reachable", async () => {
    Dimensions.set({ window: { width: 390, height: 844, scale: 2, fontScale: 1 }, screen: { width: 390, height: 844, scale: 2, fontScale: 1 } });
    const listeners = new Map<string, (event: { endCoordinates: { height: number } }) => void>();
    jest.spyOn(Keyboard, "addListener").mockImplementation(((name: string, listener: (event: { endCoordinates: { height: number } }) => void) => {
      listeners.set(name, listener);
      return { remove: () => listeners.delete(name) };
    }) as never);
    await render(<One list={{ state: "ready", options: voices(2) }} writes={[]} custom />);
    await press("Voice, Not set");
    await press("Custom input");
    await act(async () => listeners.get("keyboardWillShow")?.({ endCoordinates: { height: 336 } }));
    const shown = StyleSheet.flatten(screen.getByTestId("picker-panel").props.style);
    expect(shown.bottom).toBe(16 + 336);
    expect(shown.maxHeight).toBe(844 - 32 - 336);
    expect(screen.getByRole("button", { name: "Use this value" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    await act(async () => listeners.get("keyboardWillHide")?.({ endCoordinates: { height: 0 } }));
    expect(StyleSheet.flatten(screen.getByTestId("picker-panel").props.style).bottom).toBe(16);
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
