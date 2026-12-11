/**
 * Diagnostics on demand: on only in an iOS build made with `ALPHAAVATAR_DIAGNOSTICS=1`
 * (app.config.ts; the native module's `Diagnostics`), none elsewhere. Each line goes to the
 * system log led by `at=`, the wall clock in ms since the epoch (`Date.now()`): the time base
 * the native code, the CI and the Host share, as no runtime's monotonic clock is another's.
 * Callers give only what may be read: never a query, a code or a credential.
 */
export interface Diagnostics {
  note(line: string): void;
  /** Name the requests made with `signal` (a route attempt's): the transport's lines say it. */
  name(signal: AbortSignal, trace: string): void;
  traceOf(signal: AbortSignal | undefined): string | undefined;
}

/** None here (a browser, the desktop application's page). */
export function diagnostics(): Diagnostics | null {
  return null;
}
