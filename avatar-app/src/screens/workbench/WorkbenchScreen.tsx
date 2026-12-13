/**
 * Workbench (Figma App / Shell primary section): its place is kept for the batch that fills it, and
 * nothing in it is invented: no task or run is shown.
 */
import { FactCard, PageHeading, Panel } from "../../components/content/blocks";
import { Shell } from "../../components/shell/shell";
import { useText } from "../../i18n";

export function WorkbenchScreen() {
  const t = useText().workbench;
  return (
    <Shell section="workbench" location={{ title: t.title, subtitle: t.subtitle }}>
      <PageHeading title={t.title} lead={t.lead} />
      <Panel>
        <FactCard fact={{ caption: t.tasks, title: t.notYet, lines: [t.noTasks] }} />
      </Panel>
    </Shell>
  );
}
