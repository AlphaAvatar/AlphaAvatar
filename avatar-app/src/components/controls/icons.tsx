import { Image, type ImageStyle, type StyleProp } from "react-native";

import { size } from "../../theme";

/**
 * The design's App icons, one folder each beside its vector, drawn at 1x, 2x and 3x
 * (assets/icons/<family>/<name>/): controls/, Figma App / Icon at 16 points, what a control does
 * (back, check, close, refresh, settings), and the compact Settings header's own (Figma Settings /
 * Compact header 5620:136846): previous (Back one level, 10 by 18), open-directory (Open
 * directory, 12 by 7) and exit (Return to app, 22 by 22); symbols/, Settings / Symbol at 20, what
 * a row is about (network, activity, setup, shield; qr-code, link, server, inbox and local, Add a
 * Host's ways in, Figma Settings / Symbol 5676:136420–136459 and 5658:24620). They are decoration:
 * what they do is said by the label of the control that holds them.
 */
const ICONS = {
  back: { source: require("../../../assets/icons/controls/back/back.png"), width: size.icon, height: size.icon },
  check: { source: require("../../../assets/icons/controls/check/check.png"), width: size.icon, height: size.icon },
  close: { source: require("../../../assets/icons/controls/close/close.png"), width: size.icon, height: size.icon },
  refresh: { source: require("../../../assets/icons/controls/refresh/refresh.png"), width: size.icon, height: size.icon },
  settings: { source: require("../../../assets/icons/controls/settings/settings.png"), width: size.icon, height: size.icon },
  previous: { source: require("../../../assets/icons/controls/previous/previous.png"), width: 10, height: 18 },
  "open-directory": { source: require("../../../assets/icons/controls/open-directory/open-directory.png"), width: 12, height: 7 },
  exit: { source: require("../../../assets/icons/controls/exit/exit.png"), width: 22, height: 22 },
  network: { source: require("../../../assets/icons/symbols/network/network.png"), width: size.symbol, height: size.symbol },
  activity: { source: require("../../../assets/icons/symbols/activity/activity.png"), width: size.symbol, height: size.symbol },
  setup: { source: require("../../../assets/icons/symbols/setup/setup.png"), width: size.symbol, height: size.symbol },
  shield: { source: require("../../../assets/icons/symbols/shield/shield.png"), width: size.symbol, height: size.symbol },
  "qr-code": { source: require("../../../assets/icons/symbols/qr-code/qr-code.png"), width: size.symbol, height: size.symbol },
  link: { source: require("../../../assets/icons/symbols/link/link.png"), width: size.symbol, height: size.symbol },
  server: { source: require("../../../assets/icons/symbols/server/server.png"), width: size.symbol, height: size.symbol },
  inbox: { source: require("../../../assets/icons/symbols/inbox/inbox.png"), width: size.symbol, height: size.symbol },
  local: { source: require("../../../assets/icons/symbols/local/local.png"), width: size.symbol, height: size.symbol },
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, style }: { readonly name: IconName; readonly style?: StyleProp<ImageStyle> }) {
  const { source, width, height } = ICONS[name];
  return <Image source={source} style={[{ width, height }, style]} accessible={false} accessibilityElementsHidden importantForAccessibility="no" />;
}

/**
 * What a Settings destination is (Figma App / Settings / Destination symbol 7016:3542), one folder
 * each in assets/icons/destinations/: a 24-unit line drawing with 2-unit strokes at 84% white, drawn
 * at 20. One meaning per function wherever it is named: Overview a computer, Preferences a gear,
 * Hosts a server, Updates a download, Access a shield, Avatar a waveform, Setup sliders, Doctor a
 * stethoscope; the shared ones (network, invitation, language, credentials, devices, files, audio,
 * details) where a row names them. Decoration beside the name, never a target of its own.
 */
const DESTINATIONS = {
  overview: require("../../../assets/icons/destinations/overview/overview.png"),
  preferences: require("../../../assets/icons/destinations/preferences/preferences.png"),
  hosts: require("../../../assets/icons/destinations/hosts/hosts.png"),
  updates: require("../../../assets/icons/destinations/updates/updates.png"),
  access: require("../../../assets/icons/destinations/access/access.png"),
  avatar: require("../../../assets/icons/destinations/avatar/avatar.png"),
  setup: require("../../../assets/icons/destinations/setup/setup.png"),
  doctor: require("../../../assets/icons/destinations/doctor/doctor.png"),
  network: require("../../../assets/icons/destinations/network/network.png"),
  invitation: require("../../../assets/icons/destinations/invitation/invitation.png"),
  language: require("../../../assets/icons/destinations/language/language.png"),
  credentials: require("../../../assets/icons/destinations/credentials/credentials.png"),
  devices: require("../../../assets/icons/destinations/devices/devices.png"),
  files: require("../../../assets/icons/destinations/files/files.png"),
  audio: require("../../../assets/icons/destinations/audio/audio.png"),
  details: require("../../../assets/icons/destinations/details/details.png"),
} as const;

export type Destination = keyof typeof DESTINATIONS;

export function DestinationIcon({ name }: { readonly name: Destination }) {
  return <Image source={DESTINATIONS[name]} style={{ width: size.symbol, height: size.symbol }} accessible={false} accessibilityElementsHidden importantForAccessibility="no" />;
}
