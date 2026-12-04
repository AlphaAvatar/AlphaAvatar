import type { CompatibilityValue } from "../../services/connection/connection-view";

export interface VersionAdvice {
  readonly title: string;
  readonly text: string;
}

/**
 * Whether this App and a Host may talk, in words (Figma handoff, Compatibility): which side to
 * update when one is older; matching builds when the same version speaks another protocol; and
 * "unknown", with no upgrade target guessed, when the Host's version cannot be read. Nothing here
 * offers an update: the App has none to run.
 */
export function versionAdvice(value: CompatibilityValue): VersionAdvice {
  const { host, app } = value;
  if (value.state === "compatible") {
    return { title: "Compatible", text: `App ${app.version} / Host ${host?.version ?? app.version}. Protocol revisions match.` };
  }
  if (value.reason === "answer") {
    return {
      title: "Unexpected answer",
      text: `The versions match, but the Host's ${value.where ?? ""} answer is not one this App reads. Use matching App and Host builds.`,
    };
  }
  if (value.state === "unconfirmed" || host === null) {
    return {
      title: "Compatibility unknown",
      text: "The Host did not report its version in a way this App reads, so whether they can work together is unknown. No upgrade target is guessed. Nothing was sent but the version check.",
    };
  }
  switch (value.reason) {
    case "host_older":
      return { title: "Update the Host to match this App", text: `The Host runs ${host.version}; this App is ${app.version}.` };
    case "app_older":
      return { title: "Update this App to match the Host", text: `This App is ${app.version}; the Host runs ${host.version}.` };
    case "protocol_differs":
      return {
        title: "These builds do not match",
        text: `Both are ${app.version}, but they speak protocol ${app.protocol} and ${host.protocol}. Use matching App and Host builds.`,
      };
    default:
      return {
        title: "Version not recognized",
        text: `The Host reports "${host.version}", which is not a release this App can compare with ${app.version}. Use matching releases.`,
      };
  }
}
