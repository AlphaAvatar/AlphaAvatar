/**
 * The interface language (Figma S02–S07): System, English or 简体中文, the chosen one shown at
 * once, in place: nothing on the App's other pages, its connections or the work under way starts
 * again. Saving it on this device is told apart: saved, saving, checking, not saved (save again)
 * or not known to be saved (keep checking, choosing nothing again). Done returns to App
 * preferences and does nothing else.
 */
import { StyleSheet, Text, View } from "react-native";

import { PageHeading } from "../../../components/content/blocks";
import { Button } from "../../../components/controls/inputs";
import { ChoiceGroup, ChoiceRow } from "../../../components/controls/settings-rows";
import { useLayout } from "../../../components/shell/layout";
import { LANGUAGE_CHOICES, LANGUAGE_NAMES, useLanguage, useText, type LanguageChoice } from "../../../i18n";
import type { PreferencesSnapshot } from "../../../services/preferences/app-preferences";
import { colors, space, type } from "../../../theme";
import { AppSettingsShell } from "../shells";
import { choiceName } from "./language-names";

export interface LanguageActions {
  readonly choose: (language: LanguageChoice) => void;
  readonly retry: () => void;
  readonly check: () => void;
}

export function LanguageScreen({
  preferences,
  actions,
  onDone,
}: {
  readonly preferences: PreferencesSnapshot;
  readonly actions: LanguageActions;
  readonly onDone: () => void;
}) {
  const { compact } = useLayout();
  const t = useText();
  const l = t.language;
  const { language, system } = useLanguage();
  const status = l[preferences.save];
  const action =
    preferences.save === "failed"
      ? { label: l.failed.action, onPress: actions.retry }
      : preferences.save === "unknown"
        ? { label: l.unknown.action, onPress: actions.check }
        : null;
  return (
    <AppSettingsShell page="preferences" back={{ label: l.back, context: t.settings.pages.preferences, onPress: onDone }}>
      <PageHeading title={l.title} lead={l.lead} />
      <ChoiceGroup label={l.title}>
        {LANGUAGE_CHOICES.map((choice) => (
          <ChoiceRow
            key={choice}
            label={choiceName(choice, t)}
            detail={
              choice !== "system"
                ? undefined
                : preferences.language === "system"
                  ? l.systemChosen(LANGUAGE_NAMES[language])
                  : l.systemOther(LANGUAGE_NAMES[system])
            }
            chosen={preferences.language === choice}
            onPress={() => actions.choose(choice)}
          />
        ))}
      </ChoiceGroup>
      <View style={styles.status} accessibilityLiveRegion="polite">
        <Text style={styles.statusTitle}>{status.title}</Text>
        {status.lines(LANGUAGE_NAMES[language], choiceName(preferences.saved, t)).map((line) => (
          <Text key={line} style={styles.statusLine}>
            {line}
          </Text>
        ))}
        {action !== null ? (
          <View style={styles.action}>
            <Button label={action.label} onPress={action.onPress} primary wide={compact} />
          </View>
        ) : null}
      </View>
      <Text style={styles.note}>{l.note}</Text>
      <View style={styles.action}>
        <Button label={l.done} onPress={onDone} wide={compact} />
      </View>
    </AppSettingsShell>
  );
}

const styles = StyleSheet.create({
  status: { gap: space.xxs, marginTop: space.lg },
  statusTitle: { ...type.readingMedium, color: colors.text },
  statusLine: { ...type.body, color: colors.text },
  note: { ...type.caption, color: colors.textSecondary, marginTop: space.lg },
  // Each action at the start of its own row, there whatever the language.
  action: { flexDirection: "row", marginTop: space.md },
});
