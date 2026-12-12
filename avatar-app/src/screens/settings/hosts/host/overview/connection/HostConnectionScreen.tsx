/**
 * A Host's connection and its verification (Figma C33, C40), a page of its overview's: reached
 * whatever this device's access, so a Host not paired, unreachable or of another identity is seen
 * and repaired here. The transport, the identity, the access this device holds, the Host behind
 * it, and its routes, each checked apart. Routes are this device's: one entered here can be added or removed (the Host lists its own). Forgetting
 * the Host is this device's too, asked first: it does not stop the Avatar, and does not revoke
 * this device on the Host. Where to go once it is forgotten is the route's to decide (`onForget`):
 * only while it still shows this Host.
 *
 * This computer's Host (the desktop application's, `HostEntry.local`) is reached by the
 * application's link, as its owner: no route (none to add or remove) and no credential. What
 * forgetting it does is said as it is: AlphaAvatar finds it again and saves it anew; and where it
 * came from an earlier pairing, that pairing's credential, kept but unused, is removed too while
 * the Host still lists that device until it is revoked there.
 */
import { useState } from "react";

import { Body, ButtonRow, FactCard, Note, PageHeading, Panel, SectionCaption } from "../../../../../../components/content/blocks";
import { Button, Field } from "../../../../../../components/controls/inputs";
import { Dialog } from "../../../../../../components/controls/dialog";
import { authorizationFact, dateTime, hostFact, identityFact, transportFact } from "../../../../../../components/host/facts";
import { useText } from "../../../../../../i18n";
import type { HostEntry } from "../../../../../../services/hosts/host-registry";
import { HostShell } from "../../../../shells";
import { refreshAction, type HostPageProps } from "../../page";

const TRUST = { system: "a certificate this device trusts", pinned: "a TLS key the Host's identity lists", loopback: "plain HTTP on this device" } as const;

/** What this device holds for the Host: a credential secure storage could not read is unknown, not
 * absent. */
const SAVED_ACCESS = { none: "Not paired", pairing: "Pairing not finished", held: "Paired", unknown: "Unknown" } as const;

const PERSISTENCE = { session: "for the session of the tab that paired (a new tab usually starts without it)", remembered: "remembered on this device" } as const;

function savedAccess(entry: HostEntry): string[] {
  const { credential } = entry;
  const lines = [
    {
      none: "No credential on this device.",
      pairing: `Pairing not finished (${credential.stage ?? "not sent"}).`,
      held: `Held ${credential.persistence === null ? "on this device" : PERSISTENCE[credential.persistence]}.`,
      unknown: "Secure storage could not say whether it is here.",
    }[credential.state],
  ];
  if (credential.scopes.length > 0) lines.push(`Scopes: ${credential.scopes.join(", ")}.`);
  if (credential.deviceId !== null) lines.push(`Device ID on the Host: ${credential.deviceId}.`);
  return lines;
}

type ConnectionPageProps = HostPageProps & {
  /** Disconnect this device from the Host, or connect it again (`connected`): this device's
   * connection only, kept across restarts. */
  readonly onConnected: (connected: boolean) => Promise<void>;
  /** The save mode's page (the Web, a credential kept): none where there is nothing to change. */
  readonly onSaveMode?: () => void;
  readonly onForget: () => Promise<void>;
  readonly onAddRoute: (address: string) => Promise<void>;
  readonly onRemoveRoute: (address: string) => Promise<void>;
};

/** This computer's Host: how it is reached, and what this device holds for it. */
function localAccess(entry: HostEntry): string[] {
  const lines = ["AlphaAvatar reaches this Host directly on this computer, as its owner: no pairing, no credential, no network route."];
  if (entry.routes.length > 0) lines.push("Routes saved by an earlier pairing are kept on this device, unused here.");
  if (entry.credential.state === "held" || entry.credential.state === "unknown") {
    lines.push(
      `An earlier pairing's credential is kept on this device, unused here.${entry.credential.deviceId === null ? "" : ` The Host still lists that device (${entry.credential.deviceId}) until it is revoked there.`}`,
    );
  }
  return lines;
}

function ConnectionPage({
  entry,
  connection,
  now,
  client,
  problem,
  onRetry,
  onDevicesAndAccess,
  onRefresh,
  onConnected,
  onSaveMode,
  onForget,
  onAddRoute,
  onRemoveRoute,
}: ConnectionPageProps) {
  const t = useText();
  const c = t.connection;
  const [forgetting, setForgetting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [connectProblem, setConnectProblem] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [routeProblem, setRouteProblem] = useState<string | null>(null);
  const [forgetProblem, setForgetProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // One change at a time; what failed is said beside where it was asked.
  const run = async (work: () => Promise<void>, report: (problem: string | null) => void, after?: () => void) => {
    setBusy(true);
    report(null);
    try {
      await work();
      after?.();
    } catch (error) {
      report(error instanceof Error ? error.message : "It did not finish");
    } finally {
      setBusy(false);
    }
  };
  const manual = entry.routes.filter((route) => route.source === "manual").length;

  return (
    <HostShell
      entry={entry}
      page="connection"
      problem={problem}
      onRetry={onRetry}
      onDevicesAndAccess={onDevicesAndAccess}
      footer={{
        status: connectProblem ?? undefined,
        actions: [
          entry.disconnected
            ? { label: c.connect, onPress: () => void run(() => onConnected(true), setConnectProblem), disabled: busy, primary: true }
            : { label: c.disconnect, onPress: () => setDisconnecting(true), disabled: busy },
          { label: "Forget on this device", onPress: () => setForgetting(true) },
          refreshAction(connection, onRefresh),
        ],
      }}
    >
      <PageHeading eyebrow={`${entry.name} · Technical details`} title="Connection & verification" lead="Identity, transport and authorization are checked separately." />
      {entry.disconnected ? (
        <Panel>
          <FactCard fact={{ caption: t.settings.host.pages.connection, title: c.disconnected, lines: c.disconnectedLines, tone: "inactive" }} />
        </Panel>
      ) : null}
      {onSaveMode !== undefined && entry.credential.persistence !== null ? (
        <Panel>
          <FactCard fact={{ caption: c.saveMode, title: t.saveMode.modes[entry.credential.persistence], lines: [c.saveModeLine] }} />
          <ButtonRow>
            <Button label={c.changeSaveMode} onPress={onSaveMode} />
          </ButtonRow>
        </Panel>
      ) : null}
      <Panel
        side={
          <>
            {client.kind === "browser" ? (
              <Note title="Browser guarantee">{"A browser cannot inspect or pin the actual TLS key: HTTPS plus the Host's signed identity is weaker than the native check. There is no certificate bypass."}</Note>
            ) : null}
            <Note title="Invitation contents">{"An invitation carries routes, the Host's identity key, its expiry and the pairing code. Never a long-lived credential or a provider key."}</Note>
          </>
        }
      >
        <FactCard fact={transportFact(connection, now, client)} />
        <FactCard fact={identityFact(connection, entry, now)} />
        <FactCard
          fact={{
            caption: "Saved identity",
            title: entry.identity.state === "confirmed" ? "Confirmed" : "Not confirmed",
            code: entry.identity.fingerprint,
            lines: [`Host ID ${entry.identity.hostId ?? "unknown"}.`, ...(entry.identity.confirmedAt === null ? [] : [`Confirmed ${dateTime(entry.identity.confirmedAt)}.`])],
          }}
        />
        <FactCard fact={authorizationFact(connection, entry, now)} />
        <FactCard fact={entry.local ? { caption: "Access", title: "This computer's owner", lines: localAccess(entry) } : { caption: "Saved access", title: SAVED_ACCESS[entry.credential.state], lines: savedAccess(entry) }} />
        <FactCard fact={hostFact(connection, now)} />
      </Panel>

      {entry.local ? (
        <>
          <SectionCaption>Connection</SectionCaption>
          <Panel>
            <FactCard fact={{ caption: "On this computer", title: "Through AlphaAvatar's link to this Host", lines: ["Its local socket, this computer's user's own. No address, route or network: none to add or remove."] }} />
          </Panel>
        </>
      ) : (
        <>
        <SectionCaption>Routes</SectionCaption>
        <Panel
          side={
            <Note title="One Host, several routes">{"Every route must prove the same Host identity before this device's access is used. A new address is not a new Host."}</Note>
          }
        >
          {entry.routes.length === 0 ? <FactCard fact={{ caption: "Routes", title: "No saved route", lines: ["Add an address the Host can be reached at."] }} /> : null}
          {entry.routes.map((route) => {
            const preferred = Object.entries(entry.preferred)
              .filter(([, taken]) => taken === route.address)
              .map(([network]) => network);
            return (
              <FactCard
                key={route.address}
                fact={{
                  caption: `${route.source === "manual" ? "Entered on this device" : "Listed by the Host"}${connection.route?.address === route.address ? " · taken by the last check" : ""}`,
                  title: route.address,
                  lines: [
                    route.trust === null ? "Not reached yet." : `Trusted by ${TRUST[route.trust.kind]}.`,
                    ...(preferred.length > 0 ? [`Tried first on: ${preferred.join(", ")}.`] : []),
                  ],
                }}
              />
            );
          })}
          <ButtonRow>
            {entry.routes
              .filter((route) => route.source === "manual" && (manual > 1 || entry.routes.length > 1))
              .map((route) => (
                <Button key={route.address} label={`Remove ${route.address}`} disabled={busy} onPress={() => void run(() => onRemoveRoute(route.address), setRouteProblem)} />
              ))}
          </ButtonRow>
          <Field label="Add a route" value={address} onChange={setAddress} placeholder="https://my-computer.local:8092" note="An address of this same Host: it is checked against the saved identity before anything is sent." problem={routeProblem} />
          <ButtonRow>
            <Button label="Add route" disabled={busy || address.trim() === ""} onPress={() => void run(() => onAddRoute(address.trim()), setRouteProblem, () => setAddress(""))} />
          </ButtonRow>
        </Panel>
        </>
      )}

      <Dialog
        visible={disconnecting}
        title={c.dialog.title(entry.name)}
        lead={c.dialog.lead}
        onCancel={{ label: c.dialog.keep, onPress: () => setDisconnecting(false) }}
        actions={[{ label: c.dialog.confirm, primary: true, disabled: busy, onPress: () => void run(() => onConnected(false), setConnectProblem, () => setDisconnecting(false)) }]}
      >
        <FactCard fact={{ caption: c.dialog.avatar(entry.name), title: c.dialog.avatarTitle, lines: [c.dialog.avatarLine] }} />
        <FactCard fact={{ caption: c.dialog.saved, title: c.dialog.savedTitle, lines: [c.dialog.savedLine] }} />
        {connectProblem !== null ? <Body>{connectProblem}</Body> : null}
      </Dialog>

      <Dialog
        visible={forgetting}
        title={`Forget ${entry.name} on this device?`}
        lead={entry.local ? "This removes AlphaAvatar's record of this computer's Host." : "This removes the saved connection and this device's credential from this device."}
        onCancel={{ label: "Keep it", onPress: () => { setForgetting(false); setForgetProblem(null); } }}
        actions={[
          {
            label: "Forget",
            primary: true,
            disabled: busy,
            onPress: () => void run(onForget, setForgetProblem, () => setForgetting(false)),
          },
        ]}
      >
        <FactCard fact={{ caption: `Avatar on ${entry.name}`, title: "Keeps its current state", lines: ["Forgetting, closing the App and stopping the Avatar are different actions."] }} />
        {entry.local ? (
          <FactCard fact={{ caption: "This computer's Host", title: "Found again and saved anew", lines: ["The next time AlphaAvatar finds this computer's Host (when it opens, or when the management service changes), it connects it again: nothing on the Host changes."] }} />
        ) : null}
        {entry.local && entry.credential.state === "none" ? null : (
          <FactCard
            fact={{
              caption: entry.local ? "An earlier pairing of this device" : "This device on the Host",
              title: "Stays authorized until revoked there",
              lines: entry.local ? ["Its credential is removed from this device; the Host keeps listing that device until it is revoked on the Host."] : [],
              code: entry.local ? undefined : "alphaavatar host devices --revoke DEVICE",
            }}
          />
        )}
        {forgetProblem !== null ? <Body>{forgetProblem}</Body> : null}
      </Dialog>
    </HostShell>
  );
}

/**
 * The page is one Host's: its dialog, the route being typed, what is under way and what failed
 * are that Host's. Another Host shown in its place (the same route, another ID) is a page of its
 * own: an operation still under way for the first ends as it does, and reports to no page.
 */
export function HostConnectionScreen(props: ConnectionPageProps) {
  return <ConnectionPage key={props.entry.id} {...props} />;
}
