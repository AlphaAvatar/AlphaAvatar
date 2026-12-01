import type { CompatibilityValue } from "../services/connection/connection-view";

export interface VersionAdvice {
  readonly title: string;
  readonly text: string;
}

/** What to do when this App and a Host may not talk, in words: which to upgrade, or that the
 * two are builds of different sources, or that the Host's version cannot be read. */
export function versionAdvice(value: CompatibilityValue): VersionAdvice {
  const { host, app } = value;
  if (value.state === "compatible") {
    return { title: "Same version", text: `The App and the Host are both ${app.version}, protocol ${app.protocol}.` };
  }
  if (value.state === "unconfirmed" || host === null) {
    return value.reason === "answer"
      ? {
          title: "Unexpected answer",
          text: `The Host's version matches, but its ${value.where ?? ""} answer is not one this App can read. Use an App and a Host built from the same version.`,
        }
      : {
          title: "Compatibility cannot be confirmed",
          text: `This Host does not report its version in a way this App can read; it may be older than this App (${app.version}). Nothing was sent to it. Upgrade the Host to ${app.version}.`,
        };
  }
  switch (value.reason) {
    case "host_older":
      return {
        title: "Upgrade the Host",
        text: `The Host runs ${host.version}; this App is ${app.version}. Upgrade the Host to ${app.version}.`,
      };
    case "app_older":
      return {
        title: "Upgrade this App",
        text: `This App is ${app.version}; the Host runs ${host.version}. Upgrade the App to ${host.version}.`,
      };
    case "protocol_differs":
      return {
        title: "Development builds do not match",
        text: `The App and the Host are both ${app.version} but speak protocol ${app.protocol} and ${host.protocol}: builds of different sources. Rebuild them with the matching version and protocol.`,
      };
    default:
      return {
        title: "Version not recognized",
        text: `The Host reports version "${host.version}", which is not a release version this App can compare with its own (${app.version}). Use matching releases.`,
      };
  }
}
