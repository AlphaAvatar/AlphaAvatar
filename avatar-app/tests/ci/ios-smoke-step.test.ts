/**
 * The iOS smoke test's step (.github/workflows/ios-app.yml), run as the workflow runs it: its
 * own script, read out of the workflow, with the simulator (`xcrun`), the capture (`sudo`), the
 * Host (`uv`) and waiting (`sleep`) stood in for, each check's screen given as recognized text.
 * A check failing is kept and the next ones still run, their evidence with them (review of
 * 5735bf2d); the step fails at the end; the timeline and the load are kept; never a link's URL.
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

/** Run the step with each screen showing `screens` (by check), the Host holding a request or none. */
function step(screens: Record<string, string>, { hostHolds = false } = {}) {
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
  // recognition, compiled by `xcrun swiftc`, reads the screen given for the check.
  tool(
    "xcrun",
    `case "$1 $2" in
  "swiftc -O") printf '#!/usr/bin/env bash\\ncat "${shown}/$(basename "$1" .png).txt" 2> /dev/null || true\\n' > "$4"; chmod +x "$4" ;;
  "--sdk iphonesimulator") echo 26.5 ;;
  "simctl list") echo '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-5":[{"name":"iPhone 17 Pro","udid":"SIM"}]}}' ;;
  "simctl io") : > "$5" ;;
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
  return { passed: result.status === 0, said: result.stderr + result.stdout, timeline: read("timeline.txt"), load: read("load.txt") };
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
    expect(timeline).toContain(" open reached (cold start)");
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

  it("never a link's URL or its pairing code in what it keeps or says", () => {
    const { said, timeline, load } = step({ ...RECOGNIZED, "3-running-reached": "Cannot reach 127.0.0.1:8092\n" });
    for (const kept of [said, timeline, load]) expect(kept).not.toMatch(/alphaavatar:\/\/|ABCD-EFGH/);
  });
});
