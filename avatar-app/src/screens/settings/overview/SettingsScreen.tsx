/**
 * Settings (Figma S00): this App's pages (its preferences, the Hosts saved here), apart from any
 * Host's, and adding a Host: connecting one (Add a Host) or setting one up (Get AlphaAvatar).
 * Updates, and the App's version with them, come with the page that implements them.
 */
import { StyleSheet, View } from "react-native";

import { ButtonRow, PageHeading } from "../../../components/content/blocks";
import { Button } from "../../../components/controls/inputs";
import { SettingRow } from "../../../components/controls/settings-rows";
import { paths, useNavigate } from "../../../components/shell/navigation";
import { useText } from "../../../i18n";
import { colors, radius, space } from "../../../theme";
import { AppSettingsShell } from "../shells";

export function SettingsScreen() {
  const navigate = useNavigate();
  const t = useText().settings;
  const o = t.overview;
  return (
    <AppSettingsShell page="overview">
      <PageHeading title={t.title} lead={o.lead} />
      <View style={styles.rows}>
        <SettingRow label={t.pages.preferences} detail={o.preferencesDetail} onPress={() => navigate.replace(paths.preferences)} />
        <SettingRow label={t.pages.hosts} detail={o.hostsDetail} onPress={() => navigate.replace(paths.hosts)} />
      </View>
      {/* Its other paths (Figma "Other paths"): side by side, each its label's width, on a phone too. */}
      <View style={styles.paths}>
        <ButtonRow>
          <Button label={o.connect} onPress={() => navigate.go(paths.welcome)} />
          <Button label={o.setUp} onPress={() => navigate.go(paths.install)} />
        </ButtonRow>
      </View>
    </AppSettingsShell>
  );
}

const styles = StyleSheet.create({
  // Figma's grouped rows: one surface, the rows joined by their hairlines.
  rows: { backgroundColor: colors.choice, borderRadius: radius.md, overflow: "hidden" },
  paths: { marginTop: space.md },
});
