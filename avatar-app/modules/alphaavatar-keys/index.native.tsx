/**
 * `KeyCommands` on iOS: the native view (ios/AlphaAvatarKeysModule.swift) answering a hardware
 * keyboard's keys while `active`; a plain view where the App's native side has no such module (an
 * older build, Android), its keys then unanswered. See index.tsx.
 */
import { requireNativeViewManager, requireOptionalNativeModule } from "expo-modules-core";
import type { ComponentType } from "react";
import { View, type NativeSyntheticEvent, type ViewProps } from "react-native";

import type { KeyCommandsProps } from "./index";

export type { KeyCommandsProps } from "./index";

type NativeProps = ViewProps & { readonly active: boolean; readonly onKey: (event: NativeSyntheticEvent<{ readonly key: string }>) => void };

const Native: ComponentType<NativeProps> | null = requireOptionalNativeModule("AlphaAvatarKeys") === null ? null : requireNativeViewManager<NativeProps>("AlphaAvatarKeys");

export function KeyCommands({ active, onKey, ...view }: KeyCommandsProps) {
  if (Native === null) return <View {...view} />;
  return <Native {...view} active={active} onKey={(event) => onKey(event.nativeEvent.key)} />;
}
