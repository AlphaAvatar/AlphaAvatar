/**
 * A task's provider and model, chosen for one field alone (review of 171becca, the handoff's
 * §12.2): a provider chosen only opens its models; the field is written once one is chosen,
 * provider and model together; left before that, nothing is written; another field's choice never
 * marks this one.
 */
import { describe, expect, it } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";

import { TextProvider } from "../../src/i18n";
import type { TaskModel } from "../../src/protocol";
import { TaskModelEditor } from "../../src/screens/settings/hosts/host/setup/edit/fields";

const SHOWN = { purpose: {}, title: {}, use: {} };
const providers = [
  { name: "openai", title: "OpenAI", models: ["gpt-5", "gpt-5-mini"], server: false },
  { name: "anthropic", title: "Anthropic", models: ["claude-opus-5-6", "claude-sonnet-5-6"], server: false },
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
      <TaskModelEditor model={task(["loop", "model"])} valueOf={valueOf} onSet={onSet} />
      <TaskModelEditor model={task(["memory", "model"])} valueOf={valueOf} onSet={onSet} />
    </TextProvider>
  );
}

const checked = (name: string) => screen.getAllByRole("radio", { name }).map((one) => one.props.accessibilityState?.checked === true);

describe("a task's provider and model", () => {
  it("opens a provider's models without writing; writes provider and model together once one is chosen, for its own field alone", async () => {
    const writes: string[] = [];
    await render(<Draft writes={writes} />);
    const [, memoryAnthropic] = screen.getAllByRole("radio", { name: "Anthropic" });
    await fireEvent.press(memoryAnthropic!);
    expect(writes).toEqual([]); // Opened only
    expect(checked("OpenAI")).toEqual([true, true]); // Both fields as they are
    await fireEvent.press(screen.getByRole("radio", { name: "claude-opus-5-6" }));
    expect(writes).toEqual(["memory.model.provider=anthropic", "memory.model.model=claude-opus-5-6"]);
    expect(checked("Anthropic")).toEqual([false, true]); // Memory's alone
    expect(checked("OpenAI")).toEqual([true, false]);
    expect(checked("gpt-5")).toEqual([true]); // The main model keeps its own
  });

  it("a provider opened and left before a model is chosen changes nothing", async () => {
    const writes: string[] = [];
    const shown = await render(<Draft writes={writes} />);
    await fireEvent.press(screen.getAllByRole("radio", { name: "Anthropic" })[0]!);
    await fireEvent.press(screen.getAllByRole("radio", { name: "OpenAI" })[0]!); // Back to its own
    await shown.unmount(); // Or left altogether
    expect(writes).toEqual([]);
  });
});
