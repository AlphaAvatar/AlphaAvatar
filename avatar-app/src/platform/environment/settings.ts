/** This App's page in the system's Settings: its Camera and Local Network switches, say. */
export interface SystemSettings {
  /** Open it: the person turns a switch there, and comes back. */
  open(): Promise<void>;
  /** `listener` once the App is in use again after `open` sent the person there (each time). */
  returned(listener: () => void): () => void;
}

/** None in a browser: its own site settings are the person's to find. */
export function systemSettings(): SystemSettings | null {
  return null;
}
