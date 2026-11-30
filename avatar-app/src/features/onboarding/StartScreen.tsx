import { StatusBar } from "expo-status-bar";
import { StyleSheet, Text, View } from "react-native";

import { appVersion } from "../../platform/app-info";

/**
 * The App's entry while its Host connection is built: the product name and the App's own
 * version. It shows no Host, Avatar or capability state, since none has been read.
 */
export function StartScreen() {
  const version = appVersion();
  return (
    <View style={styles.screen}>
      <Text accessibilityRole="header" style={styles.title}>
        AlphaAvatar
      </Text>
      {version !== null ? <Text style={styles.version}>App {version}</Text> : null}
      <StatusBar style="auto" />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 8 },
  title: { fontSize: 24, fontWeight: "600" },
  version: { fontSize: 14, opacity: 0.7 },
});
