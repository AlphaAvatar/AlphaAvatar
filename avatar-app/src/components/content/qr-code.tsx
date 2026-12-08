/**
 * A QR code of `text` (an invitation's link): dark modules on white, with the quiet zone the
 * standard asks for, drawn as runs of a row's dark modules so that a code of some sixty modules is
 * a few hundred views. It is shown beside the text it holds, never instead of it.
 */
import makeQr from "qrcode-generator";
import { useMemo } from "react";
import { View } from "react-native";

import { radius } from "../../theme";

const QUIET = 4; // Modules of white around it

/** Each row's runs of dark modules: `[row, from, length]`. */
function runsOf(text: string): { readonly count: number; readonly runs: readonly (readonly [number, number, number])[] } {
  const code = makeQr(0, "M");
  code.addData(text);
  code.make();
  const count = code.getModuleCount();
  const runs: [number, number, number][] = [];
  for (let row = 0; row < count; row += 1) {
    let from = -1;
    for (let column = 0; column <= count; column += 1) {
      const dark = column < count && code.isDark(row, column);
      if (dark && from < 0) from = column;
      if (!dark && from >= 0) {
        runs.push([row, from, column - from]);
        from = -1;
      }
    }
  }
  return { count, runs };
}

export function QrCode({ text, size, label }: { readonly text: string; readonly size: number; readonly label: string }) {
  const { count, runs } = useMemo(() => runsOf(text), [text]);
  const module = size / (count + QUIET * 2);
  return (
    <View accessibilityRole="image" accessibilityLabel={label} testID="qr-code" style={{ width: size, height: size, backgroundColor: "#ffffff", borderRadius: radius.sm }}>
      {runs.map(([row, from, length]) => (
        <View
          key={`${row}:${from}`}
          style={{ position: "absolute", top: (row + QUIET) * module, left: (from + QUIET) * module, width: length * module, height: module, backgroundColor: "#000000" }}
        />
      ))}
    </View>
  );
}
