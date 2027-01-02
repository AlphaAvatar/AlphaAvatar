/**
 * What Devices & access asks of a Host, two ways (log §74, §75):
 *
 * - `device`: this device, paired with a remote Host, over the connection pool's supervisor of
 *   that Host (`operate`: its route, its identity proved right before the credential goes). What
 *   it may do is the Host's to say as it reads (`forbidden` without `pair`), never what it saved
 *   of its own access. It decides requests itself.
 * - `owner`: the desktop application's own window, for this computer's Host (its local socket,
 *   the Host's own user): every call named for the Host the page shows (`AlphaAvatar-Host`); the
 *   device list, an invitation and a revocation only while the operating system's verification
 *   of whoever is at this computer lasts (nothing is read or sent otherwise); requests decided on
 *   the window's request page, where each approval is verified.
 *
 * A change is sent once, written down first (`held`): done (what the Host answered), refused (the
 * Host's code, or nothing sent at all), or not known (sent, no answer: kept, and checked).
 */
import type { HostWindowBridge, OwnerChange, OwnerSession, Unverified, Verification } from "../../../../platform/desktop";
import {
  HostError,
  type CodeOperation,
  type DeviceView,
  type IssuedCode,
  type PairingDecision,
  type PairingKind,
  type PairingRequest,
  type PairingView,
  type RemoteAccess,
  type RemoteSetting,
  type RemoteStatus,
} from "../../../../protocol";
import type { BorrowedSupervisor } from "../connection/connection-supervisor";
import type { HostClient } from "../connection/host-client";
import type { HostEntry } from "../../host-registry";
import type { ScopedChanges } from "./held-changes";

export type Change<T> =
  | { readonly outcome: "done"; readonly value: T }
  | { readonly outcome: "refused"; readonly code: string }
  | { readonly outcome: "unknown" }
  | { readonly outcome: "not_verified" };

export type OtherHost = "other_host";

/** Remote access's setting (with the request read back, if one was) and how it stands. */
export interface RemoteRead {
  readonly setting: RemoteSetting;
  readonly status: RemoteStatus;
}

export interface RemoteChange {
  readonly access: RemoteAccess;
  readonly baseRevision: number;
  readonly requestId: string;
}

export interface AccessPort {
  readonly kind: "device" | "owner";
  /** This device's own device record on the Host, if any: never revoked from here. */
  readonly selfId: string | null;
  /** Where its changes not known yet are kept, apart from any page. */
  readonly held: ScopedChanges;
  /** The pairing as the Host that answered has it (its `host_id` with it). */
  pairing(signal: AbortSignal): Promise<PairingView | OtherHost>;
  devices(hostId: string, signal: AbortSignal): Promise<readonly DeviceView[] | OtherHost | Unverified>;
  /** A new invitation, named `operation`, replacing the code generation `replaces` (null: none):
   * the Host makes it only while that is still its current code (`pairing_code_changed`). */
  invite(hostId: string, operation: string, replaces: string | null, signal: AbortSignal): Promise<Change<IssuedCode>>;
  /** What became of the invitation named `operation`: asked, never made again. Null: the Host
   * has no record of it now, which says neither that it ended nor that it was never made. */
  recover(hostId: string, operation: string, signal: AbortSignal): Promise<CodeOperation | null | OtherHost | Unverified>;
  /** The same however often it is sent: revoked, or gone (`not_found`). */
  revoke(deviceId: string, hostId: string, signal: AbortSignal): Promise<Change<DeviceView>>;
  /** Remote access's setting and how it stands (KD-63): read (`done`), or not; with `request`,
   * what became of the change that request made, read back, never sent again (the owner's
   * alone, as changing it is). */
  remote(hostId: string, request: { readonly id: string; readonly baseRevision: number } | null, signal: AbortSignal): Promise<Change<RemoteRead>>;
  /** The access remote access allows, set whole over `baseRevision` under `requestId`: sent once.
   * The Host's own user's alone (`owner`); null for a device, which reads it only, whatever it
   * holds. */
  readonly changeRemote: ((hostId: string, change: RemoteChange, signal: AbortSignal) => Promise<Change<RemoteSetting>>) | null;
  /** Deciding here (`device` only; the owner decides on the window's request page), the requests
   * of `kinds` only: a device, those made with an invitation (one made at the Host's own computer
   * is its own user's to decide, there). */
  readonly decides: {
    readonly kinds: readonly PairingKind[];
    approve(request: PairingRequest, signal: AbortSignal): Promise<Change<DeviceView>>;
    reject(request: PairingRequest, signal: AbortSignal): Promise<Change<PairingRequest>>;
    decision(request: PairingRequest, signal: AbortSignal): Promise<PairingDecision>;
  } | null;
  /** Verifying whoever is at this computer (`owner` only): the system's prompt, ending it, and
   * the verification as it stands (no Host asked). */
  readonly verification: { verify(): Promise<Verification>; cancel(): void; state(): Promise<OwnerSession> } | null;
}

/** A failure as a change's outcome: before anything was sent, refused (nothing to read again);
 * a Host's refusal, its code; sent and unanswered (or a server error, which says nothing), not
 * known. */
function failed(error: unknown, sent: boolean): Change<never> {
  const status = error instanceof HostError ? error.detail.status : undefined;
  if (status !== undefined && status >= 400 && status < 500) return { outcome: "refused", code: (error as HostError).detail.code ?? (error as HostError).kind };
  if (!sent) return { outcome: "refused", code: error instanceof HostError ? (error.detail.code ?? error.kind) : "unreachable" };
  return { outcome: "unknown" };
}

/** A remote Host this device holds `pair` on, over its supervisor; its changes kept in `held`
 * (its saved entry's). */
export function devicePort(entry: HostEntry, supervisor: BorrowedSupervisor, held: ScopedChanges): AccessPort {
  const change = async <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<Change<T>> => {
    let sent = false;
    try {
      const value = await supervisor.operate((client, own) => {
        sent = true; // From here, the Host may have it
        return work(client, own);
      }, { signal });
      return { outcome: "done", value };
    } catch (error) {
      return failed(error, sent);
    }
  };
  return {
    kind: "device",
    selfId: entry.credential.deviceId,
    held,
    pairing: (signal) => supervisor.operate((client, own) => client.pairing({ signal: own }), { signal }),
    devices: (_hostId, signal) => supervisor.operate((client, own) => client.devices({ signal: own }), { signal }),
    invite: (_hostId, operation, replaces, signal) => change((client, own) => client.newCode(operation, replaces, { signal: own }), signal),
    recover: (_hostId, operation, signal) =>
      supervisor.operate(
        (client, own) => client.codeOperation(operation, { signal: own }).catch((error: unknown) => {
          if (error instanceof HostError && error.detail.code === "not_found") return null;
          throw error;
        }),
        { signal },
      ),
    revoke: (deviceId, _hostId, signal) => change((client, own) => client.revokeDevice(deviceId, { signal: own }), signal),
    remote: (_hostId, request, signal) =>
      change(async (client, own) => {
        const [setting, status] = await Promise.all([client.remoteSetting(request, { signal: own }), client.remoteStatus({ signal: own })]);
        return { setting, status };
      }, signal),
    changeRemote: null, // Remote access is the Host's own user's to change
    decides: {
      kinds: ["invitation"],
      approve: (request, signal) => change((client, own) => client.approve(request, { signal: own }), signal),
      reject: (request, signal) => change((client, own) => client.reject(request.id, { signal: own }), signal),
      decision: (request, signal) => supervisor.operate((client, own) => client.decision(request.id, request.credential_sha256, { signal: own }), { signal }),
    },
    verification: null,
  };
}

function ownerChange<T>(answer: OwnerChange<T>): Change<T> {
  return answer.outcome === "done" ? { outcome: "done", value: answer.answer } : answer;
}

/** This computer's Host, in the desktop application's own window; its changes kept in `held`. */
export function ownerPort(bridge: HostWindowBridge, held: ScopedChanges): AccessPort {
  return {
    kind: "owner",
    selfId: null,
    held,
    pairing: () => bridge.pairing(),
    devices: (hostId) => bridge.devices(hostId),
    invite: async (hostId, operation, replaces) => {
      try {
        return ownerChange(await bridge.invite(hostId, operation, replaces));
      } catch {
        return { outcome: "unknown" }; // The bridge's answer lost: asked again by the operation
      }
    },
    revoke: async (deviceId, hostId) => {
      try {
        return ownerChange(await bridge.revoke(deviceId, hostId));
      } catch {
        return { outcome: "unknown" };
      }
    },
    recover: (hostId, operation) => bridge.codeOperation(operation, hostId),
    remote: async (hostId, request) => {
      try {
        return ownerChange(await bridge.remote(hostId, request));
      } catch {
        return { outcome: "unknown" }; // Not read: read again
      }
    },
    changeRemote: async (hostId, change) => {
      try {
        return ownerChange(await bridge.changeRemote(hostId, change));
      } catch {
        return { outcome: "unknown" }; // The bridge's answer lost: read back by its request
      }
    },
    decides: null,
    verification: {
      verify: () => bridge.verify().catch((): Verification => "not_verified"),
      cancel: () => void bridge.cancelAuthentication().catch(() => undefined),
      state: () => bridge.session(),
    },
  };
}
