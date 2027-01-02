/**
 * The App's hardware-keyboard keys for what opens over a page (the shared picker): `KeyCommands`,
 * the view it is drawn in. On iOS (index.native.tsx) a native view that answers a hardware
 * keyboard's arrows, Home, End, Return, Space and Escape while `active`, each as the Web names it
 * (ios/AlphaAvatarKeysModule.swift), giving way to a field of text holding the keyboard (its
 * typing, cursor and input method first). Elsewhere a plain view: the Web's keys reach what is
 * drawn in it as the browser gives them, so `onKey` is never called here.
 */
import type { ReactNode } from "react";
import { View, type ViewProps } from "react-native";

export interface KeyCommandsProps extends ViewProps {
  /** While true, the keys are answered (what it holds is open). */
  readonly active: boolean;
  /** A key answered, as the Web names it. */
  readonly onKey: (key: string) => void;
  readonly children?: ReactNode;
}

export function KeyCommands({ active: _active, onKey: _onKey, ...view }: KeyCommandsProps) {
  return <View {...view} />;
}
