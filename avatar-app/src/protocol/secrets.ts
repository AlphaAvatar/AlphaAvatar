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

/** A paired device's bearer token: what the Host gave this device once, on approval. */
export class DeviceToken extends Secret {
  constructor(value: string) {
    if (value.length === 0) {
      throw new RangeError("A device token is not empty");
    }
    super(value, "DeviceToken");
  }
}

/** The secret a device makes for itself to pair: it proves the device fetching the token is
 * the one that asked. The Host keeps only its hash. */
export class DeviceKey extends Secret {
  constructor(value: string) {
    if (value.length < 16 || value.length > 256) {
      throw new RangeError("A device key is 16 to 256 characters");
    }
    super(value, "DeviceKey");
  }
}
