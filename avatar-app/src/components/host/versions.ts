import type { host } from "../../i18n/messages/host/en";
import type { CompatibilityValue } from "../../services/hosts/host/connection/connection-view";

export interface VersionAdvice {
  readonly title: string;
  readonly text: string;
}

export type VersionText = typeof host.facts.versions;

/**
 * Whether this App and a Host may talk, in words (Figma handoff, Compatibility): which side to
 * update when one is older; matching builds when the same version speaks another protocol; and
 * "unknown", with no upgrade target guessed, when the Host's version cannot be read. Nothing here
 * offers an update: the App has none to run. `text`: the page's language, English by default.
 */
export function versionAdvice(value: CompatibilityValue, text: VersionText): VersionAdvice {
  const { host: theirs, app } = value;
  if (value.state === "compatible") return { title: text.compatible, text: text.compatibleText(app.version, theirs?.version ?? app.version) };
  if (value.reason === "answer") return { title: text.unexpected, text: text.unexpectedText(value.where ?? "") };
  if (value.state === "unconfirmed" || theirs === null) return { title: text.unknown, text: text.unknownText };
  switch (value.reason) {
    case "host_older":
      return { title: text.hostOlder, text: text.hostOlderText(theirs.version, app.version) };
    case "app_older":
      return { title: text.appOlder, text: text.appOlderText(app.version, theirs.version) };
    case "protocol_differs":
      return { title: text.protocolDiffers, text: text.protocolText(app.version, app.protocol, theirs.protocol) };
    default:
      return { title: text.unrecognized, text: text.unrecognizedText(theirs.version, app.version) };
  }
}
