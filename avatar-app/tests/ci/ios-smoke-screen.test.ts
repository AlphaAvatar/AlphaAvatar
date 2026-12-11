/**
 * The iOS smoke test's screen checks (.github/workflows/ios-app.yml), run as the workflow runs
 * them: its own `screen()` function, read out of the workflow, with its own
 * scripts/ios-smoke-screen.sh, the simulator's screenshot and the text recognition stood in for
 * by a recorded or written screen text. The system's prompt to open a link fails the check
 * whatever else shows (review of 4a8557c9), and its screenshot and text are kept as evidence;
 * the App's own "Open invitation" is never taken for it. The recorded texts are from the iOS App
 * run 48593214975 (f01bcb80): the welcome page, and the same with the prompt over it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

const APP = join(__dirname, "..", "..");
const WORKFLOW = join(APP, "..", ".github", "workflows", "ios-app.yml");
const RECORDED = join(APP, "tests", "fixtures", "ios-smoke");

/** The workflow's shell function `name`, as its step runs it (its YAML indentation taken off):
 * one line (`name() { …; }`), or a block up to its closing brace. */
function workflowFunction(name: string): string {
  const lines = readFileSync(WORKFLOW, "utf8").split("\n");
  const start = lines.findIndex((line) => line.trim().startsWith(`${name}() {`));
  expect(start).toBeGreaterThan(0);
  const indent = lines[start]!.length - lines[start]!.trimStart().length;
  if (lines[start]!.trim().endsWith("}")) return lines[start]!.slice(indent);
  const end = lines.findIndex((line, at) => at > start && line === `${" ".repeat(indent)}}`);
  expect(end).toBeGreaterThan(start);
  return lines
    .slice(start, end + 1)
    .map((line) => line.slice(indent))
    .join("\n");
}

const UNREACHABLE = [
  "5:19",
  "Connection",
  "Cannot reach 192.0.2.10:8092",
  "Nothing answered at its addresses. Nothing was sent.",
  "Try again",
].join("\n");
const PROMPT = ['Open in "AlphaAvatar"?', "Cancel", "Open"].join("\n");

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "alphaavatar-ios-smoke-"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Run the workflow's `screen NAME EXPECTED SECONDS` (with its own clocks and `limit`) over a
 * screen showing `shown`, each screenshot and recognition taking `slow` seconds. */
function screen(shown: string, expected: string, seconds = 3, slow: { readonly screenshot?: number; readonly recognition?: number } = {}) {
  const showing = join(scratch, "showing.txt");
  writeFileSync(showing, shown);
  const bin = join(scratch, "bin");
  mkdirSync(bin, { recursive: true });
  const taking = (secs = 0) => (secs > 0 ? `perl -e 'select(undef, undef, undef, ${secs})'` : ":");
  // The simulator's screenshot (an empty file), and the text recognition, stood in for.
  writeFileSync(join(bin, "xcrun"), `#!/usr/bin/env bash\n${taking(slow.screenshot)}\n: > "\${@: -1}"\n`, { mode: 0o755 });
  writeFileSync(join(scratch, "screen-text"), `#!/usr/bin/env bash\n${taking(slow.recognition)}\ncat "${showing}"\n`, { mode: 0o755 });
  const out = join(scratch, "out");
  const run = [
    "set -euo pipefail",
    `mkdir -p "${out}"`,
    `out="${out}" udid=test RUNNER_TEMP="${scratch}"`,
    workflowFunction("monotonic"),
    workflowFunction("limit"),
    workflowFunction("screen"),
    `screen check "${expected}" ${seconds}`,
  ].join("\n");
  const began = Date.now();
  const result = spawnSync("bash", ["-c", run], { cwd: APP, encoding: "utf8", timeout: 30_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  return {
    passed: result.status === 0,
    said: result.stderr,
    ms: Date.now() - began,
    kept: existsSync(join(out, "check.png")) && existsSync(join(out, "check.txt")) ? readFileSync(join(out, "check.txt"), "utf8") : null,
  };
}

describe("the iOS smoke test's screen check, as the workflow runs it", () => {
  it("the expected page with the system's prompt over it: fails, saying so; the screenshot and its text kept", () => {
    const shown = `${UNREACHABLE}\n${PROMPT}\n`;
    const { passed, said, kept } = screen(shown, "Cannot reach");
    expect(passed).toBe(false);
    expect(said).toContain("The system's own prompt to open the link is up");
    expect(kept).toBe(shown);
  });

  it("the prompt alone, as run 48593214975 recorded it over the welcome page: fails at once, saying so, its evidence kept", () => {
    const shown = readFileSync(join(RECORDED, "welcome-open-prompt.txt"), "utf8");
    const { passed, said, kept } = screen(shown, "Cannot reach", 120);
    expect(passed).toBe(false);
    expect(said).toContain("The system's own prompt to open the link is up");
    expect(said).not.toContain("Not on the screen within");
    expect(kept).toBe(shown);
  });

  it("its quotes as text recognition may read them (curly): the prompt still", () => {
    const { passed, said } = screen(`${UNREACHABLE}\nOpen in “AlphaAvatar”?\nCancel\nOpen\n`, "Cannot reach");
    expect(passed).toBe(false);
    expect(said).toContain("The system's own prompt to open the link is up");
  });

  it("the expected page and no prompt: passes", () => {
    expect(screen(`${UNREACHABLE}\n`, "Cannot reach").passed).toBe(true);
  });

  it('the App\'s own "Open invitation" is no prompt: the welcome page waited on, then not the page expected', () => {
    const shown = readFileSync(join(RECORDED, "welcome.txt"), "utf8");
    expect(shown).toContain("Open invitation");
    const { passed, said, kept } = screen(shown, "Cannot reach");
    expect(passed).toBe(false);
    expect(said).toContain("Not on the screen within 3s (screenshots and recognition included): Cannot reach");
    expect(said).not.toContain("prompt");
    expect(kept).toBe(shown);

    // Any page asked for: the welcome page is one.
    expect(screen(shown, "").passed).toBe(true);
  });

  it("any page asked for, the prompt up: fails", () => {
    expect(screen(readFileSync(join(RECORDED, "welcome-open-prompt.txt"), "utf8"), "").passed).toBe(false);
  });

  it("review of d5b93308: text that cannot be read (no file) is no page: exit 2, which the workflow's check takes for a failure", () => {
    const result = spawnSync("bash", ["scripts/ios-smoke-screen.sh", join(scratch, "absent.txt"), "Cannot reach"], { cwd: APP, encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(readFileSync(WORKFLOW, "utf8")).toContain("if (( shows != 1 )); then");
  });

  it("review of 773ce1b1: the check's time is measured (monotonic), slow screenshots and recognition counted: done at its time, not long after", () => {
    const { passed, said, ms } = screen(`${UNREACHABLE}\n`, "Connect to 127.0.0.1:8092", 3, { screenshot: 1, recognition: 0.5 });
    expect(passed).toBe(false);
    expect(said).toContain("Not on the screen within 3s");
    expect(ms).toBeLessThan(4_500);
  });

  it("review of bade7998: shown, but recognized only after the check's time (1.2 s + 0.9 s for 2 s): failed, its screenshot and text kept; well within it, passed", () => {
    const late = screen(`${UNREACHABLE}\n`, "Cannot reach", 2, { screenshot: 1.2, recognition: 0.9 });
    expect(late.passed).toBe(false);
    expect(late.said).toContain("On the screen only after 2s (screenshots and recognition included): Cannot reach");
    expect(late.kept).toBe(`${UNREACHABLE}\n`);

    const timely = screen(`${UNREACHABLE}\n`, "Cannot reach", 3, { screenshot: 0.2, recognition: 0.2 });
    expect(timely.passed).toBe(true);
    expect(timely.ms).toBeLessThan(3_000);
  });

  it.each([
    ["screenshot", "The screenshot failed (exit 142): not done within the check's time"],
    ["recognition", "The text recognition failed (exit 142): not done within the check's time: what it printed is not read"],
  ] as const)("review of 773ce1b1: a %s that never returns is ended within the check's time: failed, never waited on", (which, said) => {
    const result = screen(`${UNREACHABLE}\n`, "Cannot reach", 2, { [which]: 60 });
    expect(result.passed).toBe(false);
    expect(result.said).toContain(said);
    expect(result.ms).toBeLessThan(5_000);
  });

  it("the workflow has the one check: the prompt is told nowhere else in it", () => {
    const workflow = readFileSync(WORKFLOW, "utf8");
    expect(workflow).toContain('bash scripts/ios-smoke-screen.sh "$out/$name.txt" "$text"');
    expect(workflow).not.toMatch(/grep[^\n]*Open in/);
  });
});
