import { nativeTransportModule } from "../../../modules/alphaavatar-transport";
import { randomId } from "../crypto/random";
import { diagnostics } from "../environment/diagnostics";
import { nativeTransport } from "./native-transport";
import type { OwnedTransport } from "./types";

const RUNTIME = Symbol.for("alphaavatar.transport.runtime");

/**
 * This JS runtime's code, made once per runtime: kept on its global object, so that modules
 * evaluated again in it (Fast Refresh) keep it, while a reload, a new global object, makes
 * another. The native module tells runtimes apart by it.
 */
function jsRuntime(): string {
  const global = globalThis as { [RUNTIME]?: string };
  return (global[RUNTIME] ??= randomId());
}

/**
 * iOS: the App's native transport (URLSession; modules/alphaavatar-transport), a native owner of
 * its own. React Native's own fetch is never used for a Host: it follows redirects before they
 * can be refused. A build without the module (Expo Go) has none: Hosts are then unsupported,
 * and nothing is sent.
 */
export function platformTransport(): OwnedTransport | null {
  const module = nativeTransportModule();
  return module === null ? null : nativeTransport(module, jsRuntime(), randomId(), diagnostics());
}
