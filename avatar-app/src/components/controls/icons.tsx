import { Image, type ImageStyle, type StyleProp } from "react-native";

import { size } from "../../theme";

/**
 * The design's App icons (App / Icon / back, check, close, refresh, settings), as 16-point images drawn
 * from its vectors at 1x, 2x and 3x (assets/icons, their vectors beside them in source/). They are
 * decoration: what they do is said by the label of the control that holds them.
 */
const ICONS = {
  back: require("../../../assets/icons/back.png"),
  check: require("../../../assets/icons/check.png"),
  close: require("../../../assets/icons/close.png"),
  refresh: require("../../../assets/icons/refresh.png"),
  settings: require("../../../assets/icons/settings.png"),
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, style }: { readonly name: IconName; readonly style?: StyleProp<ImageStyle> }) {
  return (
    <Image
      source={ICONS[name]}
      style={[{ width: size.icon, height: size.icon }, style]}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no"
    />
  );
}
