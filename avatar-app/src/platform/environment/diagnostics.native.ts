import { nativeTransportModule } from "../../../modules/alphaavatar-transport";
import type { Diagnostics } from "./diagnostics";

export type { Diagnostics } from "./diagnostics";

// One for the process: what a route attempt names, the transport reads.
let made: Diagnostics | null | undefined;
const traces = new WeakMap<AbortSignal, string>();

/** iOS: the native module's, when this build has them. */
export function diagnostics(): Diagnostics | null {
  if (made !== undefined) return made;
  const module = nativeTransportModule();
  made =
    module?.diagnosing?.() === true && module.diagnose !== undefined
      ? {
          note: (line) => module.diagnose!(`at=${Date.now()} js ${line}`),
          name: (signal, trace) => void traces.set(signal, trace),
          traceOf: (signal) => (signal === undefined ? undefined : traces.get(signal)),
        }
      : null;
  return made;
}
