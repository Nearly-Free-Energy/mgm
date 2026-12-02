/**
 * The installation's model credential, held so that it cannot be printed
 * (#133 A3-11, ADR-009 decision 5).
 *
 * The value sits in a private field. Every way a program turns a value into
 * text on its own, `String()`, a template, `JSON.stringify`, `util.inspect`
 * and so a `console.log`, answers a fixed placeholder, and a structured clone
 * carries no private field, so the credential does not leave in a trace, a
 * log, an error message or an answer by being handed to one of them by
 * mistake. The one way to the value is `reveal()`, which only the provider's
 * adapter calls, to put it in the request it sends
 * (the one adapter file listed in `model-provider-boundary.test.ts`, A3-12);
 * `model-provider-boundary.test.ts` fails while any other file under `src/` or
 * `packages/` refers to a member of that name, called or not.
 *
 * Pure: no environment, no network.
 *
 * If a runtime stops honouring private fields, or an adapter starts keeping
 * the revealed string in an object that is logged, this protection stops
 * holding: revisit it and the canary test beside it.
 */
const PLACEHOLDER = "[model credential]";

export class ModelCredential {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  /** The credential's text, for the provider's request and nothing else. */
  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return PLACEHOLDER;
  }

  toJSON(): string {
    return PLACEHOLDER;
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return PLACEHOLDER;
  }
}
