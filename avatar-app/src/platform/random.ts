import { randomUUID } from "expo-crypto";

/** A new random identifier (a UUID), from the platform's secure random source. */
export function randomId(): string {
  return randomUUID();
}
