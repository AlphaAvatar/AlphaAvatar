/** Scanning a code with the camera, where the platform has it. */
import type { ComponentType } from "react";

/** What scanning with the camera may do now: `granted`; `undetermined` (not asked yet: asking
 * shows the system's prompt, once); `denied` (refused, or restricted on this device: only the
 * system's Settings changes it); `unavailable` (no camera here: a simulator, say). */
export type CameraAccess = "granted" | "undetermined" | "denied" | "unavailable";

export interface CodePreviewProps {
  /** Whether the camera runs and reads: off while the page is not in use. */
  readonly active: boolean;
  /** Each QR code read, as its text; nothing is read while not `active`. */
  readonly onCode: (text: string) => void;
}

export interface CodeScanner {
  /** The access as it stands, asking no one. */
  access(): Promise<CameraAccess>;
  /** Ask the person (the system's prompt, the first time only); after that, as it stands. */
  ask(): Promise<CameraAccess>;
  /** The camera's view, filling the place it is given. */
  readonly Preview: ComponentType<CodePreviewProps>;
}
