/**
 * A Host's configuration, as facts (Figma handoff, Configuration facts): what the Avatar runs
 * with, the bundles saved and the default, whether saved changes wait for a restart, and Doctor's
 * input, each apart. Read-only: changing configuration comes with a later batch.
 */
import { Body, FactCard, Note, PageHeading, Panel, SectionCaption } from "../../../../../components/content/blocks";
import { diagnosticFact, freshness, restartFact, runningConfigFact, savedConfigFact } from "../../../../../components/host/facts";
import { HostShell } from "../../../shells";
import { refreshAction, type HostPageProps } from "../page";

export function HostConfigurationScreen({ entry, connection, now, problem, onRetry, onRefresh, onDevicesAndAccess }: HostPageProps) {
  const { configs } = connection;
  const list = configs.freshness === "unknown" ? null : configs.value;
  return (
    <HostShell entry={entry} page="configuration" problem={problem} onRetry={onRetry} onDevicesAndAccess={onDevicesAndAccess} footer={{ status: "Read-only configuration facts", actions: [refreshAction(connection, onRefresh)] }}>
      <PageHeading
        eyebrow={`${entry.name} · Configuration`}
        title="Configuration facts"
        lead="What runs, what is saved and what a diagnosis would check are separate facts. Restoring the connection reads them again; it asks for no setup and runs no diagnosis."
      />
      <Panel side={<Note title="No bundle is not unconfigured">A run can name its own file. A Host with no bundle, or no default, may still run.</Note>}>
        <FactCard fact={runningConfigFact(connection, now)} />
        <FactCard fact={restartFact(connection, now)} />
        <FactCard fact={diagnosticFact()} />
      </Panel>
      <SectionCaption>{`Saved on ${entry.name}`}</SectionCaption>
      <Panel>
        <FactCard fact={savedConfigFact(connection, now)} />
        {list !== null ? (
          <>
            <FactCard
              fact={{
                caption: `Bundles · ${freshness(configs)}`,
                title: list.bundles.length === 0 ? "None found" : `${list.bundles.length}`,
                lines: list.bundles.map((bundle) => (bundle.name === list.default_bundle ? `${bundle.name} — default bundle` : bundle.name)),
              }}
            />
            <FactCard
              fact={{
                caption: `Profiles · ${freshness(configs)}`,
                title: list.profiles.length === 0 ? "None found" : `${list.profiles.length}`,
                lines: list.profiles.map((profile) => profile.name),
              }}
            />
          </>
        ) : (
          <Body>The bundles and profiles are read with management access.</Body>
        )}
      </Panel>
    </HostShell>
  );
}
