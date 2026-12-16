/**
 * A stand-in for the native side of the Host application's bridge (`platform/desktop/host-window`), the
 * parts a test does not set itself: no decision held, a running management service, verifying
 * and the local window as given. Only the pages' and services' side of the bridge is tested over
 * it; the native side (the system's authentication, the Host's socket) is not here.
 */
import { jest } from "@jest/globals";

import type { HostInfo, HostWindowBridge, HostWindowOutcome, LocalChange, OwnerChange, OwnerSession, Verification } from "../../src/platform/desktop";
import type { CodeOperation, DeviceView, IssuedCode, LocalOperation, RemoteAccess, RemoteSetting, RemoteStatus } from "../../src/protocol";

export const HOST_INFO: HostInfo = {
  name: "Studio Mac",
  hostId: "0123456789abcdef0123456789abcdef",
  fingerprint: "79CC-80D5-EC05-CD23",
  service: { state: "running", owned: true, local: "http://127.0.0.1:8091", problem: null },
};

/** The bridge's other methods, each a mock with a plain answer; `changed()` tells the pages'
 * subscribers something changed; `waits(id)`, that request `id` waits, as the application says
 * while one does. */
export function nativeRest(more: { readonly verification?: Verification; readonly opened?: LocalChange; readonly closed?: LocalChange } = {}) {
  const listeners = new Set<() => void>();
  const waiting = new Set<(requestId: string) => void>();
  const shownAgain = new Set<() => void>();
  return {
    held: jest.fn(async (): ReturnType<HostWindowBridge["held"]> => null),
    outcome: jest.fn(async (): Promise<HostWindowOutcome> => ({ outcome: "unknown" })),
    cancelAuthentication: jest.fn(async () => undefined),
    remote: jest.fn(
      async (_hostId: string, _request: { readonly id: string; readonly baseRevision: number } | null): Promise<OwnerChange<{ readonly setting: RemoteSetting; readonly status: RemoteStatus }>> => ({
        outcome: "unknown",
      }),
    ),
    changeRemote: jest.fn(
      async (_hostId: string, _change: { readonly access: RemoteAccess; readonly baseRevision: number; readonly requestId: string }): Promise<OwnerChange<RemoteSetting>> => ({ outcome: "unknown" }),
    ),
    settled: jest.fn(async (_requestId: string, _hostId: string | null) => undefined),
    host: jest.fn(async () => HOST_INFO),
    service: jest.fn(async (_action: "start" | "stop") => HOST_INFO),
    openApp: jest.fn(async () => undefined),
    verify: jest.fn(async (): Promise<Verification> => more.verification ?? "verified"),
    openLocal: jest.fn(async (_operation: string, _hostId: string): Promise<LocalChange> => more.opened ?? { outcome: "done", window: null }),
    closeLocal: jest.fn(async (_operation: string, _hostId: string): Promise<LocalChange> => more.closed ?? { outcome: "done", window: null }),
    localOperation: jest.fn(async (_operation: string, _hostId: string): Promise<LocalOperation | null | "other_host"> => null),
    invite: jest.fn(async (_hostId: string, _operation: string, _replaces: string | null): Promise<OwnerChange<IssuedCode>> => ({ outcome: "unknown" })),
    devices: jest.fn(async (_hostId: string): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => []),
    session: jest.fn(async (): Promise<OwnerSession> => ({ state: "verified", endsAt: Date.now() + 300_000 })),
    codeOperation: jest.fn(async (_operation: string, _hostId: string): Promise<CodeOperation | null | "other_host" | "unverified" | "lapsed"> => null),
    revoke: jest.fn(async (_deviceId: string, _hostId: string): Promise<OwnerChange<DeviceView>> => ({ outcome: "unknown" })),
    subscribe: jest.fn((listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    changed: () => listeners.forEach((listener) => listener()),
    waiting: jest.fn((listener: (requestId: string) => void) => {
      waiting.add(listener);
      return () => waiting.delete(listener);
    }),
    waits: (requestId: string) => waiting.forEach((listener) => listener(requestId)),
    shown: jest.fn((listener: () => void) => {
      shownAgain.add(listener);
      return () => shownAgain.delete(listener);
    }),
    /** The window shown again, as the application says it. */
    showsAgain: () => shownAgain.forEach((listener) => listener()),
  };
}
