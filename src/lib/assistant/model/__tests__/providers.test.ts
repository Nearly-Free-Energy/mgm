import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import type { ModelPort } from "../../harness/ports";
import { ModelCredential } from "../credential";
import { ModelProviderError, ModelProviderRegistry, type ModelProviderDef } from "../providers";

const port: ModelPort = { async next() { throw new Error("not called"); } };
const def = (name = "alpha", host: string | null = "example.invalid"): ModelProviderDef => ({ name, host, create: () => port });

describe("ModelProviderRegistry", () => {
  it("starts empty, so MGM with no provider registered has none", () => {
    const registry = new ModelProviderRegistry();
    expect(registry.names()).toEqual([]);
    expect(registry.describe()).toEqual([]);
    expect(registry.has("alpha")).toBe(false);
  });

  it("registers, describes by name and host only, and undoes a registration", () => {
    const registry = new ModelProviderRegistry();
    const undo = registry.register(def());
    expect(registry.has("alpha")).toBe(true);
    expect(registry.describe()).toEqual([{ name: "alpha", host: "example.invalid" }]);
    expect(registry.create("alpha", { model: "model-1" })).toBe(port);
    undo();
    expect(registry.names()).toEqual([]);
    undo();
    expect(registry.names()).toEqual([]);
  });

  it("refuses a duplicate name, and a stale undo does not remove a newer registration", () => {
    const registry = new ModelProviderRegistry();
    const undo = registry.register(def());
    expect(() => registry.register(def())).toThrowError(expect.objectContaining({ code: "duplicate_provider" }));
    undo();
    registry.register(def());
    undo();
    expect(registry.has("alpha")).toBe(true);
  });

  it.each(["", "Alpha", "1alpha", "a b", "a".repeat(33), "../x"])("refuses the provider name %j", (name) => {
    expect(() => new ModelProviderRegistry().register(def(name))).toThrowError(
      expect.objectContaining({ code: "bad_provider_name" }),
    );
  });

  it("refuses an unknown provider and a model name that is not a vendor's kind of name", () => {
    const registry = new ModelProviderRegistry();
    registry.register(def());
    expect(() => registry.create("beta", { model: "model-1" })).toThrowError(expect.objectContaining({ code: "unknown_provider" }));
    for (const model of ["", " model", "model name", "m".repeat(65), "-model", "model\n", "x;y"]) {
      expect(() => registry.create("alpha", { model })).toThrowError(expect.objectContaining({ code: "bad_model_name" }));
    }
    expect(() => registry.create("alpha", {} as never)).toThrowError(expect.objectContaining({ code: "bad_model_name" }));
  });

  it("raises errors whose text is fixed, carrying no caller's value", () => {
    // Each catch below must run: an assertion that only runs in a catch passes if create() stops throwing.
    expect.assertions(4);
    const registry = new ModelProviderRegistry();
    const secret = "sk-ant-not-a-model-name";
    try {
      registry.create(secret, { model: secret });
    } catch (error) {
      expect(error).toBeInstanceOf(ModelProviderError);
      expect(String((error as Error).message) + JSON.stringify(error)).not.toContain(secret);
    }
    try {
      registry.register(def());
      registry.create("alpha", { model: `${secret} ` });
    } catch (error) {
      expect(error).toBeInstanceOf(ModelProviderError);
      expect(String((error as Error).message) + JSON.stringify(error)).not.toContain(secret);
    }
  });

  it("freezes what it keeps, so a definition changed later changes nothing", () => {
    const registry = new ModelProviderRegistry();
    const mutable = def();
    registry.register(mutable);
    (mutable as { host: string | null }).host = "changed.invalid";
    expect(registry.describe()).toEqual([{ name: "alpha", host: "example.invalid" }]);
  });
});

describe("ModelCredential", () => {
  const value = "sk-synthetic-credential-0123456789";
  const credential = new ModelCredential(value);

  it("gives its value only through reveal()", () => {
    expect(credential.reveal()).toBe(value);
  });

  it("is cloned without its value: a structured clone of a holder keeps an empty object, not the credential", () => {
    const clone = structuredClone({ held: credential });
    expect(clone).toEqual({ held: {} });
    expect(clone.held).not.toBeInstanceOf(ModelCredential);
    expect(Object.getOwnPropertyNames(clone.held)).toEqual([]);
    expect(JSON.stringify(clone)).not.toContain(value);
  });

  it.each([
    ["String()", () => String(credential)],
    ["a template", () => `${credential}`],
    ["concatenation", () => "key=" + credential],
    ["JSON.stringify", () => JSON.stringify({ credential })],
    ["JSON.stringify of the instance", () => JSON.stringify(credential)],
    ["util.inspect", () => inspect(credential, { depth: null, showHidden: true })],
    ["util.inspect of a holder", () => inspect({ held: { credential } }, { depth: null, showHidden: true })],
    ["Object.keys and entries", () => JSON.stringify([Object.keys(credential), Object.entries(credential), Object.getOwnPropertyNames(credential)])],
    ["a structured clone", () => JSON.stringify(structuredClone({ held: credential }))],
  ])("does not print through %s", (_name, render) => {
    const text = render();
    expect(text).not.toContain(value);
    expect(text).not.toContain("synthetic-credential");
  });
});
