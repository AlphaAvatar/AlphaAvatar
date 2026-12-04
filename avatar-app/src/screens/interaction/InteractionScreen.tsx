/**
 * Interaction (Figma App / Shell primary section): its place is kept for the batch that fills it,
 * and nothing in it is invented. No session or media is shown, and it does not follow the Host
 * Settings manages.
 */
import { FactCard, Note, PageHeading, Panel } from "../../components/content/blocks";
import { paths, useNavigate } from "../../components/shell/navigation";
import { Shell } from "../../components/shell/shell";

export function InteractionScreen({ hasHosts }: { readonly hasHosts: boolean | null }) {
  const navigate = useNavigate();
  return (
    <Shell
      section="interaction"
      location={{ title: "Interaction", subtitle: "This device" }}
      footer={hasHosts === false ? { actions: [{ label: "Connect a Host", onPress: () => navigate.go(paths.welcome), primary: true }] } : undefined}
    >
      <PageHeading title="Interaction" lead="Conversations with your Avatar will take place here." />
      <Panel side={<Note title="Not tied to Settings">Choosing a Host in Settings chooses what Settings manages, not where conversations run.</Note>}>
        <FactCard fact={{ caption: "Sessions", title: "Not available in this App yet", lines: ["This App does not start sessions or media: nothing here is a session."] }} />
        {hasHosts === false ? <FactCard fact={{ caption: "Hosts", title: "No Host connected", lines: ["Connect this App to a Host first."] }} /> : null}
      </Panel>
    </Shell>
  );
}
