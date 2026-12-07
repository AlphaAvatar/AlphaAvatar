/**
 * A stand-in for the native side of the Host application's bridge (`platform/host-window`), the
 * parts a test does not set itself: no decision held, a running management service, verifying
 * and the local window as given. Only the pages' and services' side of the bridge is tested over
 * it; the native side (the system's authentication, the Host's socket) is not here.
 */
import { jest } from "@jest/globals";

import type { HostInfo, HostWindowBridge, HostWindowOutcome, LocalChange, Verification } from "../../src/platform/desktop";

export const HOST_INFO: HostInfo = {
  name: "Studio Mac",
  hostId: "0123456789abcdef0123456789abcdef",
  fingerprint: "79CC-80D5-EC05-CD23",
  service: { state: "running", owned: true, local: "http://127.0.0.1:8091", problem: null },
};

/** The bridge's other methods, each a mock with a plain answer; `changed()` tells the pages'
 * subscribers something changed. */
export function nativeRest(more: { readonly verification?: Verification; readonly opened?: LocalChange; readonly closed?: LocalChange } = {}) {
  const listeners = new Set<() => void>();
  return {
    held: jest.fn(async (): ReturnType<HostWindowBridge["held"]> => null),
    outcome: jest.fn(async (): Promise<HostWindowOutcome> => ({ outcome: "unknown" })),
    cancelAuthentication: jest.fn(async () => undefined),
    settled: jest.fn(async (_requestId: string) => undefined),
    host: jest.fn(async () => HOST_INFO),
    service: jest.fn(async (_action: "start" | "stop") => HOST_INFO),
    openApp: jest.fn(async () => undefined),
    verify: jest.fn(async (): Promise<Verification> => more.verification ?? "verified"),
    openLocal: jest.fn(async (): Promise<LocalChange> => more.opened ?? { outcome: "done", window: null }),
    closeLocal: jest.fn(async (): Promise<LocalChange> => more.closed ?? { outcome: "done", window: null }),
    subscribe: jest.fn((listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    changed: () => listeners.forEach((listener) => listener()),
  };
}
