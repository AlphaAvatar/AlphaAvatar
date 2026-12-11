/**
 * The iOS smoke test's step (.github/workflows/ios-app.yml), run as the workflow runs it: its
 * own script, read out of the workflow, with the simulator (`xcrun`), the capture (`sudo`), the
 * Host (`uv`) and waiting (`sleep`) stood in for, each check's screen given as recognized text.
 * A check failing is kept and the next ones still run, their evidence with them (review of
 * 5735bf2d); the step fails at the end; the timeline and the load are kept; never a link's URL.
 * A screenshot or its recognition failing fails its check, whatever it printed; a command of the
 * App's life failing (launch, open, terminate) is kept and blocks the checks it is for, the
 * others and the Host's still run; a cold start not known to follow a stop never passes
 * (review of d5b93308).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

const APP = join(__dirname, "..", "..");
const WORKFLOW = join(APP, "..", ".github", "workflows", "ios-app.yml");
const LINK = "alphaavatar://pair?v=2&code=ABCD-EFGH&r=x";

/** The smoke step's script, as its `run:` block holds it. */
function stepScript(): string {
  const lines = readFileSync(WORKFLOW, "utf8").split("\n");
  const named = lines.findIndex((line) => line.trim().startsWith("- name: In a simulator, invitation links opened"));
  const run = lines.findIndex((line, at) => at > named && line.trim() === "run: |");
  expect(named).toBeGreaterThan(0);
  const body: string[] = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() !== "" && !line.startsWith(" ".repeat(10))) break;
    body.push(line.slice(10));
  }
  return body.join("\n");
}

const RECOGNIZED: Record<string, string> = {
  "1-started": "WELCOME TO ALPHAAVATAR\nConnect to your computer\nOpen invitation\n",
  "2-running-unreachable": "CONNECTION\nCannot reach 192.0.2.10:8092\nNo answer came in time over any of its addresses.\n",
  "3-running-reached": "CONNECTION\nConnect to 127.0.0.1:8092?\nRequest access\n",
  "4-cold-reached": "CONNECTION\nConnect to 127.0.0.1:8092?\nRequest access\n",
};

let work: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "alphaavatar-ios-step-"));
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

/** What fails in the stand-ins: a check's screenshot; a check's recognition (its text printed, then
 * this exit code); the nth link opened; terminating or launching the App (with this exit code). */
interface Failing {
  readonly screenshot?: string;
  readonly recognition?: readonly [string, number];
  readonly open?: number;
  readonly terminate?: number;
  readonly launch?: number;
}

/** Run the step with each screen showing `screens` (by check), the Host holding a request or none. */
function step(screens: Record<string, string>, { hostHolds = false, failing = {} as Failing } = {}) {
  const bin = join(work, "bin");
  const shown = join(work, "screens");
  const app = join(work, "app");
  const temp = join(work, "temp");
  for (const dir of [bin, shown, app, temp, join(app, "ios-ci"), join(app, "scripts")]) mkdirSync(dir, { recursive: true });
  copyFileSync(join(APP, "scripts", "ios-smoke-screen.sh"), join(app, "scripts", "ios-smoke-screen.sh"));
  for (const [name, text] of Object.entries(screens)) writeFileSync(join(shown, `${name}.txt`), text);

  const tool = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  // The simulator: an iPhone of the SDK's runtime; a screenshot is an empty file; the text
  // recognition, compiled by `xcrun swiftc`, reads the screen given for the check. Each fails
  // as `failing` says; a link that fails to open says its URL, as simctl does.
  const [recognizing, code] = failing.recognition ?? ["", 0];
  tool(
    "recognize",
    `cat "${shown}/$(basename "$1" .png).txt" 2> /dev/null || true
if [ "$(basename "$1" .png)" = "${recognizing}" ]; then echo "Vision failed" >&2; exit ${code}; fi`,
  );
  tool(
    "xcrun",
    `case "$1 $2" in
  "swiftc -O") printf '#!/usr/bin/env bash\\nexec recognize "$@"\\n' > "$4"; chmod +x "$4" ;;
  "--sdk iphonesimulator") echo 26.5 ;;
  "simctl list") echo '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-5":[{"name":"iPhone 17 Pro","udid":"SIM"}]}}' ;;
  "simctl io")
    if [ "$(basename "$5" .png)" = "${failing.screenshot ?? ""}" ]; then echo "Screenshot failed" >&2; exit 1; fi
    : > "$5" ;;
  "simctl openurl")
    echo x >> "${work}/opened"
    if [ "$(wc -l < "${work}/opened")" -eq ${failing.open ?? 0} ]; then echo "Failed to open URL $4" >&2; exit 3; fi ;;
  "simctl terminate") ${failing.terminate === undefined ? ":" : `echo "Nothing to terminate" >&2; exit ${failing.terminate}`} ;;
  "simctl launch") ${failing.launch === undefined ? "echo \"$3: 4242\"" : `echo "Launch failed" >&2; exit ${failing.launch}`} ;;
  *) : ;;
esac`,
  );
  tool("sudo", "exec sleep 30");
  tool("sleep", ":");
  // The Host: the links its invitation gives (a pairing code in them), and its requests.
  tool("uv", `if grep -q parse_qsl; then echo "${LINK}"; echo "${LINK}&r=y"; else ${hostHolds ? "exit 1" : "exit 0"}; fi`);

  const result = spawnSync("bash", ["-c", stepScript()], {
    cwd: app,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: temp, BUNDLE_ID: "io.alphaavatar.app.dev" },
  });
  const read = (name: string) => (existsSync(join(app, "ios-ci", name)) ? readFileSync(join(app, "ios-ci", name), "utf8") : "");
  return { passed: result.status === 0, said: result.stderr + result.stdout, timeline: read("timeline.txt"), load: read("load.txt"), commands: read("commands.log"), read };
}

const checks = (timeline: string) => timeline.split("\n").filter((line) => line.includes(" check ")).map((line) => line.replace(/^\d+ check /, ""));

describe("the iOS smoke step, as the workflow runs it", () => {
  it("every check met: passes; the timeline has each event at the wall clock (ms), the load a snapshot after each check", () => {
    const before = Date.now();
    const { passed, timeline, load } = step(RECOGNIZED);
    expect(passed).toBe(true);
    expect(checks(timeline)).toEqual([
      "1-started start",
      "1-started passed",
      "2-running-unreachable start",
      "2-running-unreachable passed",
      "3-running-reached start",
      "3-running-reached passed",
      "4-cold-reached start",
      "4-cold-reached passed",
      "host-no-request start",
      "host-no-request passed",
    ]);
    expect(timeline).toMatch(/^\d+ terminate:4-cold-reached$/m);
    expect(timeline).toMatch(/^\d+ open:4-cold-reached$/m);
    for (const line of timeline.trim().split("\n")) expect(Number(line.split(" ")[0])).toBeGreaterThanOrEqual(before);
    expect(load.match(/^== \d+ after /gm)).toHaveLength(4);
  });

  it("the reached link failing while running: kept; the cold start and the Host's requests still checked; the step fails at the end, naming it", () => {
    const { passed, said, timeline } = step({ ...RECOGNIZED, "3-running-reached": "CONNECTION\nCannot reach 127.0.0.1:8092\nNo answer came in time.\n" });
    expect(passed).toBe(false);
    expect(checks(timeline)).toEqual(expect.arrayContaining(["3-running-reached failed", "4-cold-reached passed", "host-no-request passed"]));
    expect(said).toContain("Failed: 3-running-reached 3-running-reached(Cannot-reach)");
  });

  it("the system's prompt over a page, or a request on the Host: failed, the rest still checked", () => {
    const prompted = step({ ...RECOGNIZED, "2-running-unreachable": `${RECOGNIZED["2-running-unreachable"]}Open in "AlphaAvatar"?\nCancel\nOpen\n` });
    expect(prompted.passed).toBe(false);
    expect(prompted.said).toContain("The system's own prompt to open the link is up");
    expect(checks(prompted.timeline)).toEqual(expect.arrayContaining(["2-running-unreachable failed", "4-cold-reached passed"]));

    const held = step(RECOGNIZED, { hostHolds: true });
    expect(held.passed).toBe(false);
    expect(held.said).toContain("Failed: host-no-request");
  });

  it("never a link's URL or its pairing code in what it keeps or says, a link failing to open included", () => {
    const { said, timeline, load, commands } = step({ ...RECOGNIZED, "3-running-reached": "Cannot reach 127.0.0.1:8092\n" }, { failing: { open: 1 } });
    expect(said).toContain("alphaavatar://(link)");
    for (const kept of [said, timeline, load, commands]) expect(kept).not.toMatch(/alphaavatar:\/\/pair|ABCD-EFGH/);
  });

  it("review of d5b93308: a screenshot failing fails its check, its error kept; the later checks and the Host's still run", () => {
    const { passed, said, timeline, read } = step(RECOGNIZED, { failing: { screenshot: "3-running-reached" } });
    expect(passed).toBe(false);
    expect(said).toContain("The screenshot failed (exit 1)");
    expect(read("3-running-reached.err")).toContain("Screenshot failed");
    expect(checks(timeline)).toEqual(expect.arrayContaining(["3-running-reached failed", "4-cold-reached passed", "host-no-request passed"]));
  });

  it("review of d5b93308: the recognition printing the expected title, then failing (exit 9): failed, what it printed not read as the screen", () => {
    const { passed, said, timeline, read } = step(RECOGNIZED, { failing: { recognition: ["3-running-reached", 9] } });
    expect(passed).toBe(false);
    expect(said).toContain("The text recognition failed (exit 9)");
    expect(read("3-running-reached.err")).toContain("Vision failed");
    expect(checks(timeline)).toEqual(expect.arrayContaining(["3-running-reached failed", "4-cold-reached passed", "host-no-request passed"]));
    expect(checks(timeline)).not.toContain("3-running-reached passed");
  });

  it("review of d5b93308: a link failing to open: kept with its check, which is blocked; the next checks and the Host's still run", () => {
    const { passed, said, timeline, commands } = step(RECOGNIZED, { failing: { open: 1 } });
    expect(passed).toBe(false);
    expect(said).toContain("open:2-running-unreachable failed (exit 3)");
    expect(commands).toContain("open:2-running-unreachable: Failed to open URL alphaavatar://(link)");
    expect(checks(timeline)).toEqual(["1-started start", "1-started passed", "2-running-unreachable blocked", "3-running-reached start", "3-running-reached passed", "4-cold-reached start", "4-cold-reached passed", "host-no-request start", "host-no-request passed"]);
    expect(said).toContain("Failed: open:2-running-unreachable 2-running-unreachable(blocked)");
  });

  it("review of d5b93308: after the running check failed, terminating failing (exit 42): the cold start blocked, never passed, never opened; the Host still checked; failed at the end", () => {
    const { passed, said, timeline } = step({ ...RECOGNIZED, "3-running-reached": "Cannot reach 127.0.0.1:8092\n" }, { failing: { terminate: 42 } });
    expect(passed).toBe(false);
    expect(said).toContain("terminate:4-cold-reached failed (exit 42)");
    expect(timeline).not.toMatch(/ open:4-cold-reached$/m);
    expect(checks(timeline)).toEqual(expect.arrayContaining(["3-running-reached failed", "4-cold-reached blocked", "host-no-request passed"]));
    expect(checks(timeline)).not.toContain("4-cold-reached passed");
    expect(said).toContain("terminate:4-cold-reached 4-cold-reached(blocked)");
  });

  it("review of d5b93308: the App failing to launch: every check it is for blocked; the Host still checked", () => {
    const { passed, timeline } = step(RECOGNIZED, { failing: { launch: 5, terminate: 1 } });
    expect(passed).toBe(false);
    expect(checks(timeline)).toEqual(["1-started blocked", "2-running-unreachable blocked", "3-running-reached blocked", "4-cold-reached blocked", "host-no-request start", "host-no-request passed"]);
  });
});
