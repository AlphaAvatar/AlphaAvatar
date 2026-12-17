/**
 * Preferences (Figma S01; Preferences / EN · 100% · Full content 5702:11201): this App's own, on
 * this device, apart from any Host's. Appearance (one, dark), the interface language, which opens
 * its own page, and Accessibility: the App's own Reduce motion and Reduce transparency, which
 * reduce as the system's settings do (a row says when the system already does). Audio, platform
 * permissions and reset come with the work that implements them. A change applies at once; its
 * save is said under the groups, naming the changes a save not confirmed is about, with Save again
 * or Keep checking where it failed or is unknown; the language row says the language's own (a
 * failed save of a reduction is never the language's).
 */
import { StyleSheet, Text, View } from "react-native";

import { PageHeading } from "../../../components/content/blocks";
import { Button, Toggle } from "../../../components/controls/inputs";
import { RowGroup, SettingRow, SettingsGroup } from "../../../components/controls/settings-rows";
import { useSystemReducedMotion, useSystemReducedTransparency } from "../../../components/shell/layout";
import { LANGUAGE_NAMES, useLanguage, useText } from "../../../i18n";
import type { BorrowedPreferences, PreferencesSnapshot } from "../../../services/preferences/app-preferences";
import { colors, space, type } from "../../../theme";
import { AppSettingsShell } from "../shells";
import { choiceName } from "./language-names";

export type PreferenceActions = Pick<BorrowedPreferences, "reduce" | "retry" | "check">;

export function PreferencesScreen({ preferences, actions, onLanguage }: { readonly preferences: PreferencesSnapshot; readonly actions: PreferenceActions; readonly onLanguage: () => void }) {
  const t = useText();
  const p = t.preferences;
  const shown = LANGUAGE_NAMES[useLanguage().language];
  const system = preferences.language === "system";
  const systemMotion = useSystemReducedMotion();
  const systemTransparency = useSystemReducedTransparency();
  // The changes not known saved, named in the page's order; with none, the record's save says
  // nothing more.
  const names = { language: p.language, reduceMotion: p.reduceMotion, reduceTransparency: p.reduceTransparency };
  const pending = (Object.keys(names) as (keyof typeof names)[]).filter((what) => preferences.saves[what] !== "saved");
  const state = pending.length === 0 ? "saved" : preferences.save;
  const note = preferences.saved === null ? p.notRead : p.note[state](p.list(pending.map((what) => names[what])));
  const action = state === "failed" ? { label: p.saveAgain, onPress: actions.retry } : state === "unknown" ? { label: p.keepChecking, onPress: actions.check } : null;
  return (
    <AppSettingsShell page="preferences">
      <PageHeading title={p.title} lead={p.lead} />
      <SettingsGroup title={p.group}>
        <RowGroup>
          <SettingRow label={p.appearance} value={p.dark} />
          <SettingRow label={p.language} detail={p.languageDetail[preferences.saves.language](shown, system)} value={choiceName(preferences.language, t)} onPress={onLanguage} />
        </RowGroup>
      </SettingsGroup>
      <SettingsGroup title={p.accessibility}>
        <RowGroup>
          <Toggle
            inset
            label={p.reduceMotion}
            note={systemMotion ? `${p.reduceMotionDetail} ${p.systemReduces}` : p.reduceMotionDetail}
            value={preferences.reduceMotion}
            onChange={(on) => actions.reduce("motion", on)}
          />
          <Toggle
            inset
            label={p.reduceTransparency}
            note={systemTransparency ? `${p.reduceTransparencyDetail} ${p.systemReduces}` : p.reduceTransparencyDetail}
            value={preferences.reduceTransparency}
            onChange={(on) => actions.reduce("transparency", on)}
          />
        </RowGroup>
      </SettingsGroup>
      <View style={styles.status} accessibilityLiveRegion="polite">
        <Text style={styles.note}>{note}</Text>
        {action !== null ? (
          <View style={styles.action}>
            <Button label={action.label} onPress={action.onPress} primary />
          </View>
        ) : null}
      </View>
    </AppSettingsShell>
  );
}

const styles = StyleSheet.create({
  status: { marginTop: space.lg, gap: space.md },
  note: { ...type.caption, color: colors.textSecondary },
  // At the start of its own row, there whatever the language.
  action: { flexDirection: "row" },
});
