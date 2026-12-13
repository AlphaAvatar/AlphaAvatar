/**
 * The Hosts saved on this device (Figma C04; none yet, H00): each a row with where it is and how
 * it is, every one connected on its own. Opening one makes it the Host Settings manages; adding
 * one opens Add a Host. Checking a Host's status again from its row (Figma's Check, Refresh) is
 * not offered yet: which states offer it is still to be decided.
 */
import { StyleSheet, Text, View } from "react-native";

import { FactCard, PageHeading, Panel } from "../../../components/content/blocks";
import { SettingRow } from "../../../components/controls/settings-rows";
import { hostSummary } from "../../../components/host/facts";
import { paths, useNavigate } from "../../../components/shell/navigation";
import { useText } from "../../../i18n";
import type { ConnectionState } from "../../../services/connection/connection-view";
import type { RegistrySnapshot } from "../../../services/hosts/host-registry";
import { colors, radius, space, type } from "../../../theme";
import { AppSettingsShell } from "../shells";

/** `connections`: each saved Host's own connection (every saved Host is connected at once). */
export function HostsScreen({ list, connections }: { readonly list: RegistrySnapshot; readonly connections: Readonly<Record<string, ConnectionState>> }) {
  const navigate = useNavigate();
  const t = useText();
  const h = t.hosts;
  const add = { label: h.add, onPress: () => navigate.go(paths.welcome), primary: true };

  if (list.state === "ready" && list.hosts.length === 0) {
    const e = h.empty;
    return (
      <AppSettingsShell page="hosts" footer={{ actions: [{ label: e.install, onPress: () => navigate.go(paths.install) }, add] }}>
        <PageHeading title={e.title} lead={e.lead} />
        <FactCard fact={{ caption: e.caption, title: e.none, lines: [e.source] }} outlined />
        <Text style={styles.note}>{e.ways}</Text>
        <View style={styles.rows}>
          <SettingRow label={e.details} onPress={() => navigate.go(paths.pair({}))} />
        </View>
      </AppSettingsShell>
    );
  }

  let body;
  if (list.state === "failed") {
    body = (
      <Panel>
        <FactCard fact={{ caption: h.saved, title: h.unreadable, lines: [h.storage[list.failure ?? "read_failed"], h.nothingChanged] }} />
      </Panel>
    );
  } else if (list.state !== "ready") {
    body = (
      <Panel>
        <FactCard fact={{ caption: h.saved, title: h.loading, tone: "waiting" }} />
      </Panel>
    );
  } else {
    body = (
      <>
        <View style={styles.rows}>
          {list.hosts.map((entry) => {
            const summary = hostSummary(entry, connections[entry.id]!, t.host.facts);
            return (
              <SettingRow
                key={entry.id}
                label={`${entry.name} · ${entry.local ? h.thisComputer : h.remote}`}
                detail={[summary.title, ...(summary.lines ?? [])].join(" · ")}
                onPress={() => navigate.replace(paths.host(entry.id))}
              />
            );
          })}
        </View>
        <Text style={styles.note}>{h.footnote}</Text>
      </>
    );
  }

  return (
    <AppSettingsShell page="hosts" footer={{ actions: [add] }}>
      <PageHeading title={h.title} lead={h.lead} />
      {body}
    </AppSettingsShell>
  );
}

const styles = StyleSheet.create({
  // Figma's grouped rows: one surface, the rows joined by their hairlines.
  rows: { backgroundColor: colors.choice, borderRadius: radius.md, overflow: "hidden" },
  note: { ...type.body, color: colors.textSecondary, marginVertical: space.md },
});
