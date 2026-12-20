/**
 * A real Host for integration tests: `alphaavatar host start` from this repository's workspace,
 * in a temporary application home, with no Avatar configuration and no model.
 *
 * The test is two parties at once. As a device it uses the network listener, as the App does.
 * As the Host's own user it uses the private local socket, as the CLI does: to create pairing
 * codes, approve requests, revoke devices and stop the Host.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { APP_VERSIONS, PROTOCOL_HEADER, VERSION_HEADER } from "../../../src/protocol";

const REPOSITORY = resolve(__dirname, "../../../..");
export const HOST_BIN = process.env.ALPHAAVATAR_BIN ?? join(REPOSITORY, ".venv", "bin", "alphaavatar");

/** A Host that announces another release version or protocol revision than this checkout's,
 * as one built from other sources would: its version patched before its management service
 * is imported. For tests only, from this repository's workspace. */
export interface OtherBuild {
  readonly version?: string;
  readonly protocol?: string;
}

export interface LocalAnswer {
  readonly status: number;
  readonly json: unknown;
}

export interface RunningHost {
  readonly home: string;
  /** The network entry, as a device reaches it; the same across `halt` and `resume`. */
  readonly url: string;
  /** The local entry, this computer's browser's (`http://127.0.0.1:<port>`); the same origin
   * across `halt` and `resume`. */
  readonly localUrl: string;
  /** A call as the Host's own user, through its local socket. */
  /** `host`: the Host the call is meant for (`AlphaAvatar-Host`), as the desktop application's
   * native side names it; another Host refuses it (`other_host`). */
  local(method: string, path: string, body?: unknown, host?: string): Promise<LocalAnswer>;
  /** The Host's own user approves request `id` as it shows it (its comparison code, credential
   * hash and scopes, read first, as `alphaavatar host pair --approve` does). */
  approve(id: string): Promise<LocalAnswer>;
  /** Stop the Host process (as `alphaavatar host stop` does), keeping its home. */
  halt(): Promise<void>;
  /** Kill the Host process (SIGKILL), keeping its home: as a crash or a power loss leaves it,
   * nothing settled. */
  kill(): Promise<void>;
  /** Start it again on its home and port: the same Host, its devices kept, restarted. */
  resume(): Promise<void>;
  /** Stop the Host and remove its home. */
  stop(): Promise<void>;
}

const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));

function exited(child: ChildProcess, ms: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((done) => {
    const timer = setTimeout(() => done(false), ms);
    child.once("exit", () => {
      clearTimeout(timer);
      done(true);
    });
  });
}

/** As that Host's own CLI calls it: of its release and protocol. */
function versionsOf(other: OtherBuild | null) {
  return { version: other?.version ?? APP_VERSIONS.version, protocol: other?.protocol ?? APP_VERSIONS.protocol };
}

function socketCall(socket: string, method: string, path: string, body: unknown, other: OtherBuild | null, host?: string) {
  const { version, protocol } = versionsOf(other);
  return new Promise<LocalAnswer>((done, fail) => {
    // Every change is JSON: one of no fields sends {}.
    const payload = body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body);
    const call = request(
      {
        socketPath: socket,
        path,
        method,
        headers: {
          [VERSION_HEADER]: version,
          [PROTOCOL_HEADER]: protocol,
          ...(host === undefined ? {} : { "AlphaAvatar-Host": host }),
          ...(payload === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }),
        },
      },
      (answer) => {
        let text = "";
        answer.setEncoding("utf8");
        answer.on("data", (chunk: string) => (text += chunk));
        answer.on("end", () => done({ status: answer.statusCode ?? 0, json: JSON.parse(text) }));
      },
    );
    call.on("error", fail);
    call.end(payload);
  });
}

interface Launched {
  readonly child: ChildProcess;
  readonly url: string;
  readonly localUrl: string;
  readonly socket: string;
  readonly other: OtherBuild | null;
}

/** `alphaavatar host start` on `home`, its network entry on `port` and its local entry on
 * `localPort` (0: any free one), once it is listening; off loopback (`bind`), it serves its own
 * certificate. */
async function launch(home: string, port: number, localPort: number, bind: string, other: OtherBuild | null): Promise<Launched> {
  // Only what the Host needs: no credentials from the caller's environment, and its working
  // directory is the home, so no .env file of the repository is read.
  const environment: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? home,
    ALPHAAVATAR_HOME: home,
    ALPHAAVATAR_MODEL_OFFLINE: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    NO_COLOR: "1",
  };
  const runFile = join(home, "run", "host", "host.json");
  await rm(runFile, { force: true });
  const arguments_ = ["host", "start", "--bind", bind, "--port", String(port), "--local-port", String(localPort)];
  const patched = [
    other?.version === undefined ? "" : `import alphaavatar.host.version as v; v.__version__ = ${JSON.stringify(other.version)}`,
    // What it publishes, read at each call: whatever imported its protocol() first reads this.
    other?.protocol === undefined
      ? ""
      : `import alphaavatar.host.service.management.api.contract as c; p = c.published(); c.published = lambda: {**p, "protocol": ${JSON.stringify(other.protocol)}}`,
    `from alphaavatar.host.main import main; raise SystemExit(main(${JSON.stringify(arguments_)}))`,
  ].filter((line) => line !== "");
  const child = spawn(other === null ? HOST_BIN : join(dirname(HOST_BIN), "python"), other === null ? arguments_ : ["-c", patched.join("\n")], {
    cwd: home,
    env: environment,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let errors = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => (errors = (errors + chunk).slice(-4000)));

  let found: { url: string | null; listen: string; local: string; socket: string } | undefined;
  for (let waited = 0; waited < 60_000 && found === undefined; waited += 100) {
    if (child.exitCode !== null) break;
    if (existsSync(runFile)) {
      try {
        found = JSON.parse(await readFile(runFile, "utf8"));
      } catch {
        // Written atomically; a partial read is not expected, but try again.
      }
    }
    if (found === undefined) await delay(100);
  }
  if (found === undefined) {
    child.kill("SIGKILL");
    throw new Error(`The Host did not start:\n${errors}`);
  }
  // On every address the Host knows no URL a client reaches; this machine's loopback does.
  const url = found.url ?? found.listen.replace("//0.0.0.0:", "//127.0.0.1:");
  return { child, url, localUrl: found.local, socket: found.socket, other };
}

async function halt(launched: Launched): Promise<void> {
  if (launched.child.exitCode !== null) return;
  await socketCall(launched.socket, "POST", "/api/host/stop", undefined, launched.other).catch(() => undefined);
  if (!(await exited(launched.child, 30_000))) {
    launched.child.kill("SIGKILL");
    await exited(launched.child, 5_000);
  }
}

export async function startHost({ bind = "127.0.0.1", other = null }: { bind?: string; other?: OtherBuild | null } = {}): Promise<RunningHost> {
  if (!existsSync(HOST_BIN)) {
    throw new Error(
      `No Host at ${HOST_BIN}: run \`uv sync --all-packages --locked\` in the repository, ` +
        "or set ALPHAAVATAR_BIN",
    );
  }

  const home = await mkdtemp(join(tmpdir(), "alphaavatar-app-it-"));
  let running: Launched;
  try {
    running = await launch(home, 0, 0, bind, other);
  } catch (error) {
    await rm(home, { recursive: true, force: true });
    throw error;
  }
  const { url, localUrl } = running;
  const port = Number(new URL(url).port);
  const localPort = Number(new URL(localUrl).port);
  return {
    home,
    url,
    localUrl,
    local: (method, path, body, host) => socketCall(running.socket, method, path, body, other, host),
    async approve(id) {
      const listed = (await socketCall(running.socket, "GET", "/api/pairing", undefined, other)).json as {
        requests: { id: string; comparison_code: string; credential_sha256: string; scopes: string[] }[];
      };
      const shown = listed.requests.find((request) => request.id === id);
      const named = shown === undefined ? { comparison_code: "000000", credential_sha256: "0".repeat(64), scopes: ["manage"] } : { comparison_code: shown.comparison_code, credential_sha256: shown.credential_sha256, scopes: shown.scopes };
      return socketCall(running.socket, "POST", `/api/pairing/requests/${encodeURIComponent(id)}/approve`, named, other);
    },
    halt: () => halt(running),
    async kill() {
      running.child.kill("SIGKILL");
      await exited(running.child, 5_000);
    },
    async resume() {
      running = await launch(home, port, localPort, bind, other);
      if (running.url !== url) throw new Error(`The Host came back at ${running.url}, not ${url}`);
      if (running.localUrl !== localUrl) throw new Error(`Its local entry came back at ${running.localUrl}, not ${localUrl}`);
    },
    async stop() {
      await halt(running);
      await rm(home, { recursive: true, force: true });
    },
  };
}
