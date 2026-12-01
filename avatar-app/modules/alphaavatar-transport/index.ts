/**
 * The native side of the App's Host transport on iOS (ios/): URLSession, redirects never
 * followed, certificates trusted by the system or by the SPKI pin the user confirmed. The App
 * reaches it through `nativeTransport` (src/platform/http/native-transport.ts), never directly.
 */
import { requireOptionalNativeModule } from "expo-modules-core";

export interface NativeRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
  readonly timeoutMs: number;
  readonly pin: string | null;
}

/** One exchange's result: an answer, or why there is none. It never rejects. */
export interface NativeOutcome {
  readonly ok: boolean;
  readonly status: number;
  readonly text: string;
  /** How the certificate that answered was trusted: `system`, `pinned`, or null for HTTP. */
  readonly tls: "system" | "pinned" | null;
  /** The answering certificate's SPKI pin; for `untrusted`, the one it showed. */
  readonly spki: string | null;
  readonly failure: "network" | "timeout" | "aborted" | "redirected" | "untrusted" | null;
  readonly message: string | null;
}

export interface NativeTransportModule {
  send(id: string, request: NativeRequest): Promise<NativeOutcome>;
  /** End the exchange `id`: it resolves as `aborted`, whatever it would have answered. */
  cancel(id: string): void;
}

/** The module, when this build of the App has it (an iOS build made with `pnpm ios`); null in
 * one without it, such as Expo Go. */
export function nativeTransportModule(): NativeTransportModule | null {
  return requireOptionalNativeModule<NativeTransportModule>("AlphaAvatarTransport");
}
