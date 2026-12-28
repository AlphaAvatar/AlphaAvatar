/**
 * The device's network, as far as the platform tells (log §30.4.4, §31.2.3): its kind, and each
 * change of it. Route probing follows it (services/hosts/host/connection/routes.ts): a route of a local network
 * is tried only where one may be, and each change starts probing again.
 *
 * - `wifi`, `wired`: a local network.
 * - `cellular`: no local network: its routes are not tried.
 * - `none`: offline: only this device's own routes (loopback).
 * - `unknown`: online, of a kind not told (a browser; iOS when the path is of no kind it
 *   names): every route is tried, a local network's first, and never taken for "no LAN".
 */
import type { NativeTransportModule } from "../../../modules/alphaavatar-transport";
export type NetworkKind = "wifi" | "wired" | "cellular" | "none" | "unknown";

export interface NetworkState {
  readonly kind: NetworkKind;
  /** Counts changes: what failed on an earlier network says nothing about this one. */
  readonly epoch: number;
}

export interface DeviceNetwork {
  current(): NetworkState;
  /** Called with each change; returns the function that stops it. */
  subscribe(listener: (state: NetworkState) => void): () => void;
}

/** A network that never changes, of `kind`: where the platform tells nothing. */
export function unchangingNetwork(kind: NetworkKind = "unknown"): DeviceNetwork {
  return { current: () => ({ kind, epoch: 0 }), subscribe: () => () => undefined };
}

/**
 * The listeners of a network the platform reports changes of, `watch` started for the first
 * and stopped after the last; `kind` read when asked. Each report counts as a change.
 */
export function watchedNetwork(kind: () => NetworkKind, watch: (changed: () => void) => () => void): DeviceNetwork {
  const listeners = new Set<(state: NetworkState) => void>();
  let epoch = 0;
  let stop: (() => void) | null = null;
  const current = (): NetworkState => ({ kind: kind(), epoch });
  const changed = () => {
    epoch += 1;
    const state = current();
    [...listeners].forEach((listener) => listener(state));
  };
  return {
    current,
    subscribe(listener) {
      listeners.add(listener);
      stop ??= watch(changed);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && stop !== null) {
          stop();
          stop = null;
        }
      };
    },
  };
}

const KINDS: readonly string[] = ["wifi", "wired", "cellular", "none", "unknown"];

/** The path a native side watches (`NWPathMonitor`): iOS's module, or the desktop application's
 * bridge to the same code. */
export function modulePath(module: Pick<NativeTransportModule, "networkKind" | "addListener">): DeviceNetwork {
  const kind = (): NetworkKind => {
    const told = module.networkKind();
    return KINDS.includes(told) ? (told as NetworkKind) : "unknown";
  };
  return watchedNetwork(kind, (changed) => {
    const subscription = module.addListener("onNetworkChange", changed);
    return () => subscription.remove();
  });
}
