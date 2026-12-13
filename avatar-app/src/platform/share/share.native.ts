/**
 * Handing text on from the App on a device (iOS): copied to the system clipboard, or offered to
 * the system's share sheet (which can copy it too).
 */
import * as Clipboard from "expo-clipboard";
import { Share } from "react-native";

import type { TextOut } from "./share";

export type { Copied, Shared, TextOut } from "./share";

export function textOut(): TextOut {
  return {
    copy: async (text) => {
      try {
        // The clipboard API there does not say it was written: a refusal is its own failure.
        return (await Clipboard.setStringAsync(text)) === false ? "failed" : "copied";
      } catch {
        return "failed";
      }
    },
    share: async (text, title) => {
      try {
        const done = await Share.share({ message: text, title });
        return done.action === Share.sharedAction ? "shared" : "not_shared";
      } catch {
        return "failed";
      }
    },
  };
}
