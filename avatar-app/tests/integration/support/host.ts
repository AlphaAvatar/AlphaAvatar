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
import { join, resolve } from "node:path";

const REPOSITORY = resolve(__dirname, "../../../..");
export const HOST_BIN = process.env.ALPHAAVATAR_BIN ?? join(REPOSITORY, ".venv", "bin", "alphaavatar");

export interface LocalAnswer {
  readonly status: number;
  readonly json: unknown;
}

export interface RunningHost {
  readonly home: string;
  /** The network listener, as a device reaches it. */
  readonly url: string;
  /** A call as the Host's own user, through its local socket. */
  local(method: string, path: string, body?: unknown): Promise<LocalAnswer>;
  /** Stop the Host (as `alphaavatar host stop` does) and remove its home. */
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

function socketCall(socket: string, method: string, path: string, body?: unknown) {
  return new Promise<LocalAnswer>((done, fail) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const call = request(
      {
        socketPath: socket,
        path,
        method,
        headers: payload === undefined ? {} : { "Content-Type": "application/json" },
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

export async function startHost(): Promise<RunningHost> {
  if (!existsSync(HOST_BIN)) {
    throw new Error(
      `No Host at ${HOST_BIN}: run \`uv sync --all-packages --locked\` in the repository, ` +
        "or set ALPHAAVATAR_BIN",
    );
  }

  const home = await mkdtemp(join(tmpdir(), "alphaavatar-app-it-"));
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
  const child = spawn(HOST_BIN, ["host", "start", "--port", "0"], {
    cwd: home,
    env: environment,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let errors = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => (errors = (errors + chunk).slice(-4000)));

  const runFile = join(home, "run", "host.json");
  let found: { url: string; socket: string } | undefined;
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
    await rm(home, { recursive: true, force: true });
    throw new Error(`The Host did not start:\n${errors}`);
  }

  const { url, socket } = found;
  return {
    home,
    url,
    local: (method, path, body) => socketCall(socket, method, path, body),
    async stop() {
      if (child.exitCode === null) {
        await socketCall(socket, "POST", "/v1/host/stop").catch(() => undefined);
        if (!(await exited(child, 30_000))) {
          child.kill("SIGKILL");
          await exited(child, 5_000);
        }
      }
      await rm(home, { recursive: true, force: true });
    },
  };
}
