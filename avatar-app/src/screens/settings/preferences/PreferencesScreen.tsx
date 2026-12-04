/**
 * App preferences (Figma S01), as this App has them: one dark appearance, English, and the
 * system's motion and text size. There is nothing yet to choose.
 */
import { useWindowDimensions } from "react-native";

import { FactCard, PageHeading, Panel } from "../../../components/content/blocks";
import { useReducedMotion } from "../../../components/shell/layout";
import { AppSettingsShell } from "../shells";

export function PreferencesScreen() {
  const reduced = useReducedMotion();
  const { fontScale } = useWindowDimensions();
  return (
    <AppSettingsShell page="preferences" title="App preferences">
      <PageHeading title="App preferences" lead="How this App appears on this device." />
      <Panel>
        <FactCard fact={{ caption: "Appearance", title: "Dark", lines: ["This App has one appearance."] }} />
        <FactCard fact={{ caption: "Language", title: "English", lines: ["The interface language of this App."] }} />
        <FactCard fact={{ caption: "Motion", title: "Follows the system", lines: [reduced ? "Reduced motion is on: nothing moves." : "Reduced motion is off."] }} />
        <FactCard fact={{ caption: "Text size", title: "Follows the system", lines: [`Text at ${Math.round(fontScale * 100)}%: pages reflow to fit it.`] }} />
      </Panel>
    </AppSettingsShell>
  );
}
