/**
 * The interface language (Figma S02–S07): System, English or 简体中文, the chosen one shown at
 * once, in place: nothing on the App's other pages, its connections or the work under way starts
 * again. Saving it on this device is told apart: saved, saving, checking, not saved (save again)
 * or not known to be saved (keep checking, choosing nothing again), its action beside what it
 * says, as wide as its label: the language's own, whatever became of a save of another choice.
 * Done, after the page, returns to Preferences and does nothing else.
 */
import { StyleSheet, Text, View } from "react-native";

import { PageHeading } from "../../../components/content/blocks";
import { Button } from "../../../components/controls/inputs";
import { ChoiceGroup, ChoiceRow } from "../../../components/controls/settings-rows";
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
  const t = useText();
  const l = t.language;
  const { language, system } = useLanguage();
  const save = preferences.saves.language;
  const status = l[save];
  const action = save === "failed" ? { label: l.failed.action, onPress: actions.retry } : save === "unknown" ? { label: l.unknown.action, onPress: actions.check } : null;
  return (
    <AppSettingsShell page="preferences" inner={l.title} footer={{ actions: [{ label: l.done, onPress: onDone }] }}>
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
        {status.lines(LANGUAGE_NAMES[language], preferences.saved === null ? l.notKnown : choiceName(preferences.saved.language, t), preferences.language === "system").map((line) => (
          <Text key={line} style={styles.statusLine}>
            {line}
          </Text>
        ))}
        {action !== null ? (
          <View style={styles.action}>
            <Button label={action.label} onPress={action.onPress} primary />
          </View>
        ) : null}
      </View>
      <Text style={styles.note}>{l.note}</Text>
    </AppSettingsShell>
  );
}

const styles = StyleSheet.create({
  status: { gap: space.xxs, marginTop: space.lg },
  statusTitle: { ...type.readingMedium, color: colors.text },
  statusLine: { ...type.body, color: colors.text },
  note: { ...type.caption, color: colors.textSecondary, marginTop: space.lg },
  // At the start of its own row, there whatever the language.
  action: { flexDirection: "row", marginTop: space.md },
});
