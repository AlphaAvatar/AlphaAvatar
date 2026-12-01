import { StatusBar } from "expo-status-bar";
import { StyleSheet, Text, View } from "react-native";

import { appVersion } from "../../platform/app-info";
import { Actions, Button, Fact } from "../common/blocks";
import type { Line } from "../hosts/connection-lines";

export interface StartScreenProps {
  /** The chosen Host and its connection, axis by axis; none when no Host is chosen. */
  readonly host?: { readonly name: string; readonly address: string; readonly lines: readonly Line[] } | null;
  /** A pairing request kept from before, still waiting. */
  readonly waiting?: boolean;
  readonly onPair?: () => void;
}

/**
 * The App's entry: the product and the App's own version; the way to connect to a computer's
 * Host; and the chosen Host's connection as it is read, never assumed.
 */
export function StartScreen({ host = null, waiting = false, onPair }: StartScreenProps) {
  const version = appVersion();
  return (
    <View style={styles.screen}>
      <Text accessibilityRole="header" style={styles.title}>
        AlphaAvatar
      </Text>
      {version !== null ? <Text style={styles.version}>App {version}</Text> : null}
      {host !== null ? (
        <View style={styles.host}>
          <Fact label={host.name} value={host.address} />
          {host.lines.map((line) => (
            <Fact key={line.label} label={line.label} value={line.value} />
          ))}
        </View>
      ) : null}
      {onPair !== undefined ? (
        <Actions>
          <Button primary={host === null} title={waiting ? "Continue pairing" : "Connect to your computer"} onPress={onPair} />
        </Actions>
      ) : null}
      <StatusBar style="auto" />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 8 },
  title: { fontSize: 24, fontWeight: "600" },
  version: { fontSize: 14, opacity: 0.7 },
  host: { alignSelf: "stretch", maxWidth: 640, gap: 8, marginTop: 16 },
});
