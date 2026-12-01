/**
 * Whether this App and a Host may talk: the same release version and protocol revision, never
 * the build. The release version is the repository's `VERSION` (package.json carries it, as
 * every released component does); the protocol revision is the Host contract's hash, generated
 * with the App's types. A release version is `X.Y.Z`, compared number by number, never as text.
 */
import packageJson from "../../package.json";
import { PROTOCOL, type Hello, type Versions } from "./generated";

/** This App's release version. */
export const RELEASE_VERSION: string = packageJson.version;

/** This App's release version and protocol revision, as each request carries them. */
export const APP_VERSIONS: Versions = { version: RELEASE_VERSION, protocol: PROTOCOL };

/**
 * How a Host stands to this App:
 * - `same`: they may talk;
 * - `host_older`, `app_older`: their releases differ, and which is older says which to upgrade;
 * - `protocol_differs`: the same release, another protocol revision: builds of different
 *   sources, to rebuild from the same one;
 * - `unrecognized`: a version that is no release's, which says nothing of which is older.
 */
export type VersionRelation = "same" | "host_older" | "app_older" | "protocol_differs" | "unrecognized";

const RELEASE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

/** A release version's numbers; null for text that is no release's `X.Y.Z`. */
export function release(version: string): readonly [number, number, number] | null {
  const found = RELEASE.exec(version);
  return found === null ? null : [Number(found[1]), Number(found[2]), Number(found[3])];
}

export function relation(host: Versions, app: Versions = APP_VERSIONS): VersionRelation {
  if (host.version === app.version) return host.protocol === app.protocol ? "same" : "protocol_differs";
  const hostRelease = release(host.version);
  const appRelease = release(app.version);
  if (hostRelease === null || appRelease === null) return "unrecognized";
  for (let index = 0; index < 3; index += 1) {
    if (hostRelease[index] !== appRelease[index]) {
      return hostRelease[index]! < appRelease[index]! ? "host_older" : "app_older";
    }
  }
  return "unrecognized"; // Unreachable: equal numbers are the same text.
}

/** What a Host's bootstrap answer says of it, for comparing. */
export function versionsOf(hello: Hello): Versions {
  return { version: hello.version, protocol: hello.protocol };
}
