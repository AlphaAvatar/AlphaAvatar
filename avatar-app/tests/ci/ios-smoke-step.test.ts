/**
 * The iOS smoke test's step (.github/workflows/ios-app.yml), run as the workflow runs it: its
 * own script, read out of the workflow, with the simulator (`xcrun`), the capture (`sudo`), the
 * Host (`uv`) and waiting (`sleep`) stood in for, each check's screen given as recognized text.
 * A check failing is kept and the next ones still run, their evidence with them (review of
 * 5735bf2d); the step fails at the end; the timeline and the load are kept; never a link's URL.
 * A screenshot or its recognition failing fails its check, whatever it printed; a command of the
 * App's life failing (launch, open, terminate) is kept and blocks the checks it is for, the
 * others and the Host's still run; a cold start not known to follow a stop never passes
 * (review of d5b93308). The simulator is the one booted before the build (`SIMULATOR_UDID`),
 * never booted again, and nothing of the App runs before it is installed; each check's time is
 * measured on the monotonic clock, screenshots included (review of 773ce1b1): here a fake one,
 * Python's `time.monotonic` set by `sitecustomize`, moved by `sleep` and by each screenshot (1 s).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

const APP = join(__dirname, "..", "..");
const WORKFLOW = join(APP, "..", ".github", "workflows", "ios-app.yml");
const LINK = "alphaavatar://pair?v=2&code=ABCD-EFGH&r=x";

const SMOKE = "In a simulator, invitation links opened";
const BOOT = "A simulator of the SDK's runtime, booting while the App builds";

/** A step's script, as its `run:` block holds it. */
function stepScript(name = SMOKE): string {
  const lines = readFileSync(WORKFLOW, "utf8").split("\n");
  const named = lines.findIndex((line) => line.trim().startsWith(`- name: ${name}`));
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
  // The fake monotonic clock (seconds), moved by `advance SECONDS`.
  const python = join(work, "py");
  mkdirSync(python, { recursive: true });
  writeFileSync(join(python, "sitecustomize.py"), FAKE_MONOTONIC);
  tool("advance", `python3 -c 'import os, sys; p = os.environ["FAKE_MONOTONIC"]; t = float(open(p).read() or 0) if os.path.exists(p) else 0.0; open(p, "w").write(str(t + float(sys.argv[1])))' "$1"`);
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
    `echo "$*" >> "${work}/xcrun.log"
case "$1 $2" in
  "swiftc -O") printf '#!/usr/bin/env bash\\nexec recognize "$@"\\n' > "$4"; chmod +x "$4" ;;
  "--sdk iphonesimulator") echo 26.5 ;;
  "simctl list") echo '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-5":[{"name":"iPhone 17 Pro","udid":"SIM"}]}}' ;;
  "simctl io")
    advance 1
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
  tool("sleep", 'advance "$1"');
  // The Host: the links its invitation gives (a pairing code in them), and its requests.
  tool("uv", `if grep -q parse_qsl; then echo "${LINK}"; echo "${LINK}&r=y"; else ${hostHolds ? "exit 1" : "exit 0"}; fi`);

  const result = spawnSync("bash", ["-c", stepScript()], {
    cwd: app,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      RUNNER_TEMP: temp,
      BUNDLE_ID: "io.alphaavatar.app.dev",
      SIMULATOR_UDID: "SIM",
      PYTHONPATH: python,
      FAKE_MONOTONIC: join(work, "monotonic"),
    },
  });
  const read = (name: string) => (existsSync(join(app, "ios-ci", name)) ? readFileSync(join(app, "ios-ci", name), "utf8") : "");
  const calls = existsSync(join(work, "xcrun.log")) ? readFileSync(join(work, "xcrun.log"), "utf8").trim().split("\n") : [];
  return { passed: result.status === 0, said: result.stderr + result.stdout, timeline: read("timeline.txt"), load: read("load.txt"), commands: read("commands.log"), read, calls };
}

/** Python's monotonic clock, read from a file the stand-ins move (a test's own clock). */
const FAKE_MONOTONIC = `import os, time
_path = os.environ.get("FAKE_MONOTONIC")
if _path:
    def _monotonic():
        try:
            with open(_path) as f:
                return float(f.read() or 0)
        except FileNotFoundError:
            return 0.0
    time.monotonic = _monotonic
`;

const checks = (timeline: string) =>
  timeline
    .split("\n")
    .filter((line) => line.includes(" check "))
    .map((line) => line.replace(/^\d+ check /, "").replace(/ ms=\d+$/, ""));

describe("the simulator, booted before the build (review of 773ce1b1)", () => {
  it("its own step, after Xcode is selected and before the build: the iPhone of the SDK's runtime booted, its UDID passed on; nothing of the App installed, run or opened", () => {
    const bin = join(work, "bin");
    const root = join(work, "root");
    for (const dir of [bin, join(root, "avatar-app", "ios-ci")]) mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(bin, "xcrun"),
      `#!/usr/bin/env bash
echo "$*" >> "${work}/xcrun.log"
case "$1 $2" in
  "--sdk iphonesimulator") echo 26.5 ;;
  "simctl list") echo '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-4":[{"name":"iPhone 17","udid":"OLD"}],"com.apple.CoreSimulator.SimRuntime.iOS-26-5":[{"name":"iPad Air","udid":"PAD"},{"name":"iPhone 17 Pro","udid":"SIM"}]}}' ;;
  *) : ;;
esac
`,
      { mode: 0o755 },
    );
    const env = join(work, "github.env");
    const result = spawnSync("bash", ["-c", stepScript(BOOT)], { cwd: root, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_ENV: env } });
    expect(result.status).toBe(0);
    expect(readFileSync(env, "utf8")).toBe("SIMULATOR_UDID=SIM\n");
    const calls = readFileSync(join(work, "xcrun.log"), "utf8").trim().split("\n");
    expect(calls.filter((call) => call.startsWith("simctl ") && !call.startsWith("simctl list"))).toEqual(["simctl boot SIM"]);
    expect(readFileSync(join(root, "avatar-app", "ios-ci", "timeline.txt"), "utf8")).toMatch(/^\d+ simulator boot SIM\n\d+ simulator boot returned\n$/);

    const steps = readFileSync(WORKFLOW, "utf8")
      .split("\n")
      .filter((line) => /^ {6}- (name|uses):/.test(line))
      .map((line) => line.replace(/^ {6}- (name|uses): /, ""));
    const index = (name: string) => steps.findIndex((step) => step.startsWith(name));
    expect(index(BOOT)).toBe(index("Xcode, selected and checked") + 1);
    expect(index(BOOT)).toBeLessThan(index("Compiled for the iOS Simulator"));
    // Between the boot and the smoke test, no step runs the App.
    const between = readFileSync(WORKFLOW, "utf8").split(`- name: ${BOOT}`)[1]!.split(`- name: ${SMOKE}`)[0]!;
    expect(between.split("- name: ").slice(1).join("")).not.toMatch(/simctl (install|launch|openurl)/);
  });
});

describe("Xcode, selected and checked (review of 79730374)", () => {
  /** Run the step with an xcodebuild that writes its two lines apart, as a real one may: a reader
   * that stops after the first (`| head -1`) leaves its second write a Broken pipe. */
  function checked(version: string) {
    const bin = join(work, "bin");
    const root = join(work, "root");
    mkdirSync(bin, { recursive: true });
    mkdirSync(root, { recursive: true });
    writeFileSync(join(bin, "sudo"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(bin, "xcodebuild"), `#!/usr/bin/env bash\necho "Xcode ${version}"\nsleep 0.3\necho "Build version 17F42"\n`, { mode: 0o755 });
    writeFileSync(join(bin, "sw_vers"), "#!/usr/bin/env bash\necho ProductVersion: 26.0\n", { mode: 0o755 });
    writeFileSync(join(bin, "xcrun"), "#!/usr/bin/env bash\necho 26.5\n", { mode: 0o755 });
    const result = spawnSync("bash", ["-c", stepScript("Xcode, selected and checked")], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_WORKSPACE: root, XCODE_APP: "/Applications/Xcode_26.6.app", XCODE_VERSION: "26.6" },
    });
    return { status: result.status, said: `${result.stdout}${result.stderr}`, evidence: existsSync(join(root, "avatar-app", "ios-ci")) };
  }

  it("reads the version whole: the version wanted passes, its evidence directory made first; another fails, saying which", () => {
    const passed = checked("26.6");
    expect(passed.status).toBe(0);
    expect(passed.said).toContain("Xcode 26.6");
    expect(passed.evidence).toBe(true);

    const other = checked("26.5");
    expect(other.status).toBe(1);
    expect(other.said).toContain("Xcode 26.5 selected, not 26.6");
    expect(other.evidence).toBe(true); // What failed is kept where the next step looks
  });
});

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

  it("review of 773ce1b1: the simulator booted before the build, reused: never booted or made again, every command on it; the App installed before it is first launched, no link opened before", () => {
    const { passed, calls, timeline } = step(RECOGNIZED);
    expect(passed).toBe(true);
    const simctl = calls.filter((call) => call.startsWith("simctl ") && !call.startsWith("simctl list"));
    expect(simctl.filter((call) => /^simctl (boot|create|erase|clone) /.test(call))).toEqual([]);
    for (const call of simctl) expect(call.split(" ")[2]).toBe("SIM");
    const at = (pattern: RegExp) => simctl.findIndex((call) => pattern.test(call));
    expect(at(/^simctl bootstatus SIM -b$/)).toBe(0);
    expect(at(/^simctl install SIM /)).toBeGreaterThan(at(/^simctl bootstatus/));
    expect(at(/^simctl launch SIM /)).toBeGreaterThan(at(/^simctl install SIM /));
    expect(at(/^simctl openurl /)).toBeGreaterThan(at(/^simctl launch SIM /));
    expect(timeline).toMatch(/^\d+ simulator bootstatus SIM$/m);
  });

  it("review of 773ce1b1: a check never met ends at its measured time, each screenshot (1 s here) counted with the waits: fewer looks than the waits alone allow", () => {
    const { passed, said, calls } = step({ ...RECOGNIZED, "3-running-reached": "Cannot reach 127.0.0.1:8092\n" });
    expect(passed).toBe(false);
    expect(said).toContain("Not on the screen within 120s (screenshots and recognition included)");
    const looks = calls.filter((call) => call.endsWith("/3-running-reached.png")).length;
    // 120 s: each look 1 s and a wait of up to 3 s, so at most 30; counting the waits alone, 41.
    expect(looks).toBeGreaterThanOrEqual(29);
    expect(looks).toBeLessThanOrEqual(31);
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
