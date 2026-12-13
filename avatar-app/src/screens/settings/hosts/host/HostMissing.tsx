import { FactCard, PageHeading, Panel } from "../../../../components/content/blocks";
import { useText } from "../../../../i18n";
import type { RegistrySnapshot } from "../../../../services/hosts/host-registry";
import { AppSettingsShell } from "../../shells";

/**
 * A Host page without its Host: the saved Hosts not read yet; not readable (then whether this Host
 * is saved here is unknown, never "not saved"); or read, and it is not among them (forgotten, or a
 * link from another device). The saved Hosts' storage is said in the Hosts' own words.
 */
export function HostMissing({ list }: { readonly list: RegistrySnapshot }) {
  const t = useText();
  const h = t.hosts;
  // A page of the Hosts: the path goes up to them.
  const inner = t.host.caption;
  const eyebrow = t.settings.pages.hosts;
  if (list.state === "idle" || list.state === "loading") {
    return (
      <AppSettingsShell page="hosts" inner={inner}>
        <PageHeading eyebrow={eyebrow} title={h.loadingTitle} />
        <Panel>
          <FactCard fact={{ caption: h.saved, title: h.loading, tone: "waiting" }} />
        </Panel>
      </AppSettingsShell>
    );
  }
  if (list.state === "failed") {
    return (
      <AppSettingsShell page="hosts" inner={inner}>
        <PageHeading eyebrow={eyebrow} title={h.unreadable} />
        <Panel>
          <FactCard fact={{ caption: inner, title: h.unknown, lines: [h.storage[list.failure ?? "read_failed"], h.unknownLine] }} />
        </Panel>
      </AppSettingsShell>
    );
  }
  return (
    <AppSettingsShell page="hosts" inner={inner}>
      <PageHeading eyebrow={eyebrow} title={h.missing} />
      <Panel>
        <FactCard fact={{ caption: h.saved, title: h.notFound, lines: [h.notFoundLine] }} />
      </Panel>
    </AppSettingsShell>
  );
}
