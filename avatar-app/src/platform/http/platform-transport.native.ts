import type { HttpTransport } from "./types";

/**
 * iOS has no Host transport yet: React Native's fetch follows redirects before they can be
 * refused, so Host calls wait for the native Swift transport (plan §13.14 step 5). Until then
 * there is none, and a connection says so (`unsupported`) rather than call through fetch.
 */
export function platformTransport(): HttpTransport | null {
  return null;
}
