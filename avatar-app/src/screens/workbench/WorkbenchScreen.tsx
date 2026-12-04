/**
 * Workbench (Figma App / Shell primary section): its place is kept for the batch that fills it, and
 * nothing in it is invented: no task or run is shown.
 */
import { FactCard, PageHeading, Panel } from "../../components/content/blocks";
import { Shell } from "../../components/shell/shell";

export function WorkbenchScreen() {
  return (
    <Shell section="workbench" location={{ title: "Workbench", subtitle: "This device" }}>
      <PageHeading title="Workbench" lead="Tasks and their runs will be followed here." />
      <Panel>
        <FactCard fact={{ caption: "Tasks", title: "Not available in this App yet", lines: ["This App does not read tasks or runs, so none are shown."] }} />
      </Panel>
    </Shell>
  );
}
