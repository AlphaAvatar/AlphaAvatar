import { StatusBar } from "expo-status-bar";
import { StyleSheet, Text, View } from "react-native";

import { Actions, Button, Fact } from "../../components/blocks";
import type { Line } from "../../components/connection-lines";
import { emphasis, font, size, space } from "../../theme";

export interface StartScreenProps {
  /** The App's release version; null when the build does not say. */
  readonly version: string | null;
  /** The chosen Host and its connection, axis by axis; none when no Host is chosen. */
  readonly host?: { readonly name: string; readonly address: string | null; readonly lines: readonly Line[] } | null;
  /** A pairing request kept from before, still waiting. */
  readonly waiting?: boolean;
  readonly onPair?: () => void;
}

/**
 * The App's entry: the product and the App's own version; the way to connect to a computer's
 * Host; and the chosen Host's connection as it is read, never assumed.
 */
export function StartScreen({ version, host = null, waiting = false, onPair }: StartScreenProps) {
  return (
    <View style={styles.screen}>
      <Text accessibilityRole="header" style={styles.title}>
        AlphaAvatar
      </Text>
      {version !== null ? <Text style={styles.version}>App {version}</Text> : null}
      {host !== null ? (
        <View style={styles.host}>
          <Fact label={host.name} value={host.address ?? "No address: the Host withdrew its own; pair again"} />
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
  screen: { flex: 1, alignItems: "center", justifyContent: "center", padding: space.xxl, gap: space.sm },
  title: { fontSize: font.display, fontWeight: font.strong },
  version: { fontSize: font.small, opacity: emphasis.quiet },
  host: { alignSelf: "stretch", maxWidth: size.content, gap: space.sm, marginTop: space.xl },
});
