import { Image, type ImageStyle, type StyleProp } from "react-native";

import { size } from "../../theme";

/**
 * The design's App icons, one folder each beside its vector, drawn at 1x, 2x and 3x
 * (assets/icons/<family>/<name>/): controls/, Figma App / Icon at 16 points, what a control does
 * (back, check, close, refresh, settings); symbols/, Settings / Symbol at 20, what a row is about
 * (network, activity, setup, shield). They are decoration: what they do is said by the label of
 * the control that holds them.
 */
const ICONS = {
  back: { source: require("../../../assets/icons/controls/back/back.png"), points: size.icon },
  check: { source: require("../../../assets/icons/controls/check/check.png"), points: size.icon },
  close: { source: require("../../../assets/icons/controls/close/close.png"), points: size.icon },
  refresh: { source: require("../../../assets/icons/controls/refresh/refresh.png"), points: size.icon },
  settings: { source: require("../../../assets/icons/controls/settings/settings.png"), points: size.icon },
  network: { source: require("../../../assets/icons/symbols/network/network.png"), points: size.symbol },
  activity: { source: require("../../../assets/icons/symbols/activity/activity.png"), points: size.symbol },
  setup: { source: require("../../../assets/icons/symbols/setup/setup.png"), points: size.symbol },
  shield: { source: require("../../../assets/icons/symbols/shield/shield.png"), points: size.symbol },
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, style }: { readonly name: IconName; readonly style?: StyleProp<ImageStyle> }) {
  const { source, points } = ICONS[name];
  return <Image source={source} style={[{ width: points, height: points }, style]} accessible={false} accessibilityElementsHidden importantForAccessibility="no" />;
}
