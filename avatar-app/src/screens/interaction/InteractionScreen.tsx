/**
 * Interaction (Figma App / Shell primary section): its place is kept for the batch that fills it,
 * and nothing in it is invented. No session or media is shown, and it does not follow the Host
 * Settings manages.
 */
import { FactCard, Note, PageHeading, Panel } from "../../components/content/blocks";
import { paths, useNavigate } from "../../components/shell/navigation";
import { Shell } from "../../components/shell/shell";
import { useText } from "../../i18n";

export function InteractionScreen({ hasHosts }: { readonly hasHosts: boolean | null }) {
  const navigate = useNavigate();
  const t = useText().interaction;
  return (
    <Shell
      section="interaction"
      location={{ title: t.title, subtitle: t.subtitle }}
      footer={hasHosts === false ? { actions: [{ label: t.connect, onPress: () => navigate.go(paths.welcome), primary: true }] } : undefined}
    >
      <PageHeading title={t.title} lead={t.lead} />
      <Panel side={<Note title={t.noteTitle}>{t.note}</Note>}>
        <FactCard fact={{ caption: t.sessions, title: t.notYet, lines: [t.noSessions] }} />
        {hasHosts === false ? <FactCard fact={{ caption: t.hosts, title: t.noHost, lines: [t.connectFirst] }} /> : null}
      </Panel>
    </Shell>
  );
}
