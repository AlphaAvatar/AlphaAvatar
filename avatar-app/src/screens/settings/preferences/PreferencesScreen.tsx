/**
 * App preferences (Figma S01): this App's own, on this device, apart from any Host's. Appearance
 * (one, dark) and the interface language, which opens its own page. Audio, the App's own motion
 * and transparency, platform permissions and reset come with the work that implements them; until
 * then motion and text size follow the system.
 */
import { StyleSheet, Text } from "react-native";

import { PageHeading } from "../../../components/content/blocks";
import { RowGroup, SettingRow, SettingsGroup } from "../../../components/controls/settings-rows";
import { LANGUAGE_NAMES, useLanguage, useText } from "../../../i18n";
import type { PreferencesSnapshot } from "../../../services/preferences/app-preferences";
import { colors, space, type } from "../../../theme";
import { AppSettingsShell } from "../shells";
import { choiceName } from "./language-names";

export function PreferencesScreen({ preferences, onLanguage }: { readonly preferences: PreferencesSnapshot; readonly onLanguage: () => void }) {
  const t = useText();
  const p = t.preferences;
  const shown = LANGUAGE_NAMES[useLanguage().language];
  const system = preferences.language === "system";
  return (
    <AppSettingsShell page="preferences">
      <PageHeading title={p.title} lead={p.lead} />
      <SettingsGroup title={p.group}>
        <RowGroup>
          <SettingRow label={p.appearance} value={p.dark} />
          <SettingRow label={p.language} detail={p.languageDetail[preferences.save](shown, system)} value={choiceName(preferences.language, t)} onPress={onLanguage} />
        </RowGroup>
      </SettingsGroup>
      <Text style={styles.note} accessibilityLiveRegion="polite">
        {p.note[preferences.save](shown, system)}
      </Text>
    </AppSettingsShell>
  );
}

const styles = StyleSheet.create({
  note: { ...type.caption, color: colors.textSecondary, marginTop: space.lg },
});
