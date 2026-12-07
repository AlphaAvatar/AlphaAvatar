/**
 * A Host's overview (Figma Settings / Host overview, canonical Large 3914:13841, Laptop 3914:14030,
 * Tablet 3914:14219, Mobile 3914:14408): its routes, identity, compatibility, authorization,
 * Avatar and configuration, each its own card, read-only. The only actions are those this App
 * can take: check again, see the connection's details, pair (when this device is not paired,
 * or its credential was refused and removed), continue a pairing kept.
 */
import { FactCard, Grid, GridCell, PageHeading } from "../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../components/controls/inputs";
import {
  ago,
  authorizationFact,
  avatarFact,
  compatibilityFact,
  diagnosticFact,
  identityFact,
  restartFact,
  routesFact,
  runningConfigFact,
  savedConfigFact,
} from "../../../../../components/host/facts";
import { paths, useNavigate, type Navigate } from "../../../../../components/shell/navigation";
import type { ConnectionState } from "../../../../../services/connection/connection-view";
import type { HostEntry } from "../../../../../services/hosts/host-registry";
import { HostShell } from "../../../shells";
import { refreshAction, type HostPageProps } from "../page";

/** The next step a fact calls for, when this App can take it: never pairing again for a 403. */
export function nextStep(entry: HostEntry, connection: ConnectionState, navigate: Pick<Navigate, "go" | "replace">, onContinuePairing: () => void): ButtonProps | null {
  const { link, identity, authorization } = connection;
  if (entry.local) {
    // This computer's Host: no route, no pairing; only another identity calls for anything.
    return identity.freshness === "current" && identity.value.state === "changed" ? { label: "Review Host identity", onPress: () => navigate.replace(paths.hostConnection(entry.id)), primary: true } : null;
  }
  if (entry.credential.state === "pairing") return { label: "Continue pairing", onPress: onContinuePairing, primary: true };
  if (link.state === "unreachable" && link.reason === "no_route") return { label: "Add a route", onPress: () => navigate.replace(paths.hostConnection(entry.id)), primary: true };
  if (identity.freshness === "current" && identity.value.state === "changed") return { label: "Review Host identity", onPress: () => navigate.replace(paths.hostConnection(entry.id)), primary: true };
  const pair = { label: "Pair again", onPress: () => navigate.go(paths.pair({ address: entry.address ?? undefined })), primary: true };
  if (authorization.freshness === "current" && authorization.value.state === "rejected") return authorization.value.cleanup === "cleared" ? pair : null;
  if (entry.credential.state === "none") return { ...pair, label: "Pair this Host" };
  return null;
}

/** `onDevicesAndAccess`: this computer's Host, in the desktop application: its Devices & access
 * (the application's own window, where the system verifies whoever is at this computer). */
export function HostOverviewScreen({ entry, connection, now, client, problem, onRetry, onRefresh, onContinuePairing, onDevicesAndAccess }: HostPageProps & { readonly onContinuePairing: () => void; readonly onDevicesAndAccess?: () => void }) {
  const navigate = useNavigate();
  const routes = routesFact(connection, entry, now, client);
  const next = nextStep(entry, connection, navigate, onContinuePairing);
  const { checkedAt } = connection.link;
  const lead = checkedAt === null ? routes.title : `${routes.title} · checked ${ago(checkedAt, now)}`;
  return (
    <HostShell
      id={entry.id}
      name={entry.name}
      page="overview"
      problem={problem}
      onRetry={onRetry}
      footer={{
        status: "Read-only Host details",
        actions: [
          refreshAction(connection, onRefresh),
          { label: "Connection details", onPress: () => navigate.replace(paths.hostConnection(entry.id)) },
          ...(entry.local && onDevicesAndAccess !== undefined ? [{ label: "Devices & access", onPress: onDevicesAndAccess }] : []),
          ...(next === null ? [] : [next]),
        ],
      }}
    >
      <PageHeading title={entry.name} lead={lead} />
      <Grid>
        <GridCell full>
          <FactCard outlined fact={routes} />
        </GridCell>
        <GridCell>
          <FactCard outlined fact={identityFact(connection, entry, now)} />
        </GridCell>
        <GridCell>
          <FactCard outlined fact={compatibilityFact(connection, now)} />
        </GridCell>
        <GridCell>
          <FactCard outlined fact={authorizationFact(connection, entry, now)} />
        </GridCell>
        <GridCell>
          <FactCard outlined fact={avatarFact(connection, now)} />
        </GridCell>
        <GridCell>
          <FactCard outlined fact={runningConfigFact(connection, now)} />
        </GridCell>
        <GridCell>
          <FactCard outlined fact={restartFact(connection, now)} />
        </GridCell>
        <GridCell>
          <FactCard outlined fact={savedConfigFact(connection, now)} />
        </GridCell>
        <GridCell>
          <FactCard outlined fact={diagnosticFact()} />
        </GridCell>
        <GridCell full>
          <FactCard
            outlined
            fact={{
              caption: "Management target only",
              title: `Managing ${entry.name}`,
              lines: ["Settings manages the Host chosen here. Interaction and Workbench do not follow this choice, and nothing here stops or starts the Avatar."],
            }}
          />
        </GridCell>
      </Grid>
    </HostShell>
  );
}
