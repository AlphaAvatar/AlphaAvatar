const REDACTED = "<redacted>";
const INSPECT = Symbol.for("nodejs.util.inspect.custom");

/**
 * A value that must not reach a log, an error or a state snapshot. Printing it, serializing it
 * or inspecting it shows only its kind; `reveal()` gives the value to the one place that sends
 * it.
 */
abstract class Secret {
  readonly #value: string;

  protected constructor(
    value: string,
    private readonly label: string,
  ) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return `${this.label}(${REDACTED})`;
  }

  toJSON(): string {
    return REDACTED;
  }

  [INSPECT](): string {
    return this.toString();
  }
}

/** The credential this device made for one Host: random bits it keeps, sends as a bearer
 * (pairing, then as a paired device), and whose SHA-256 alone the Host keeps. A Host never
 * gives one. */
export class DeviceCredential extends Secret {
  constructor(value: string) {
    if (value.length < 32 || value.length > 256) {
      throw new RangeError("A device credential is 32 to 256 characters");
    }
    super(value, "DeviceCredential");
  }
}
