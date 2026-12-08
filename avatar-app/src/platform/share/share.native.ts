/**
 * Handing text on from the App on a device (iOS): copied to the system clipboard, or offered to
 * the system's share sheet (which can copy it too).
 */
import * as Clipboard from "expo-clipboard";
import { Share } from "react-native";

export interface TextOut {
  readonly copy: ((text: string) => Promise<boolean>) | null;
  readonly share: ((text: string, title: string) => Promise<boolean>) | null;
}

export function textOut(): TextOut {
  return {
    copy: async (text) => {
      try {
        await Clipboard.setStringAsync(text);
        return true;
      } catch {
        return false;
      }
    },
    share: async (text, title) => {
      try {
        const done = await Share.share({ message: text, title });
        return done.action === Share.sharedAction;
      } catch {
        return false;
      }
    },
  };
}
