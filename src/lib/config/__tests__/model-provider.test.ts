import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ANTHROPIC_HOST,
  DEFAULT_MODEL,
  MODEL_CREDENTIAL_VARIABLE,
  MODEL_NAME_VARIABLE,
  readModelCredential,
  readModelName,
  validateModelCredentialAtStartup,
} from "../model-provider";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const KEY = "sk-synthetic-0123456789abcdef";

describe("readModelName", () => {
  it.each([undefined, "", "   ", "\n"])("reads %j as the default, Sonnet 5.5", (value) => {
    expect(readModelName({ MGM_ANTHROPIC_MODEL: value })).toEqual({ state: "default", model: "claude-sonnet-5-5" });
    expect(DEFAULT_MODEL).toBe("claude-sonnet-5-5");
  });

  it("reads a model name of the run record's shape as set, trimmed", () => {
    expect(readModelName({ MGM_ANTHROPIC_MODEL: " claude-opus-5-5\n" })).toEqual({ state: "set", model: "claude-opus-5-5" });
    expect(readModelName({ MGM_ANTHROPIC_MODEL: "model.v2-x-1" })).toEqual({ state: "set", model: "model.v2-x-1" });
  });

  it.each(["two words", "Claude-Sonnet", "-lead", "tab\tinside", "ünï", "a".repeat(61), "model/x", "model:x", "a;b", "model_x", "claude_sonnet"])(
    "reads %j as invalid, never repairing it or falling back to the default",
    (value) => {
      expect(readModelName({ MGM_ANTHROPIC_MODEL: value })).toEqual({ state: "invalid" });
    },
  );

  it("does not take the credential's variable or the vendor's own for it", () => {
    expect(readModelName({ MGM_ANTHROPIC_API_KEY: "claude-opus-5-5", ANTHROPIC_MODEL: "claude-opus-5-5" }).state).toBe("default");
  });
});

describe("readModelCredential", () => {
  it.each([undefined, "", "   ", "\n"])("reads %j as unset", (value) => {
    expect(readModelCredential({ MGM_ANTHROPIC_API_KEY: value }).state).toBe("unset");
  });

  it("reads a printable value as set, trimmed, and keeps it out of text", () => {
    const read = readModelCredential({ MGM_ANTHROPIC_API_KEY: ` ${KEY}\n` });
    expect(read.state).toBe("set");
    if (read.state !== "set") return;
    expect(read.credential.reveal()).toBe(KEY);
    expect(JSON.stringify(read)).not.toContain(KEY);
    expect(String(read.credential)).not.toContain(KEY);
  });

  it.each(["two words", "tab\tinside", "line\nbreak", "ünï", `${"k".repeat(513)}`, "a\u0000b"])(
    "reads %j as invalid",
    (value) => {
      expect(readModelCredential({ MGM_ANTHROPIC_API_KEY: value }).state).toBe("invalid");
    },
  );

  it("does not read the vendor's own variable name, so a developer's ambient key registers nothing", () => {
    expect(readModelCredential({ ANTHROPIC_API_KEY: KEY }).state).toBe("unset");
  });

  it("reads process.env when called without an argument", () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
    expect(readModelCredential().state).toBe("set");
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", "");
    expect(readModelCredential().state).toBe("unset");
  });

  it("is not a NEXT_PUBLIC name", () => {
    expect(MODEL_CREDENTIAL_VARIABLE).toBe("MGM_ANTHROPIC_API_KEY");
    expect(MODEL_CREDENTIAL_VARIABLE).not.toMatch(/NEXT_PUBLIC/);
  });
});

describe("validateModelCredentialAtStartup", () => {
  it("says nothing when no key is set", () => {
    const spies = (["error", "warn", "info", "log"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    validateModelCredentialAtStartup("none", {});
    validateModelCredentialAtStartup("none", { MGM_ANTHROPIC_API_KEY: "" });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("names the variable and the host for a usable key, never the key, and does not throw", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => validateModelCredentialAtStartup("none", { MGM_ANTHROPIC_API_KEY: KEY })).not.toThrow();
    expect(info).toHaveBeenCalledTimes(1);
    const logged = String(info.mock.calls[0][0]);
    expect(logged).toContain(MODEL_CREDENTIAL_VARIABLE);
    expect(logged).toContain(ANTHROPIC_HOST);
    expect(logged).not.toContain(KEY);
    expect(error).not.toHaveBeenCalled();
  });

  it("says no call is made yet while the destination is none, and what can be sent once it is the provider", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    validateModelCredentialAtStartup("none", { MGM_ANTHROPIC_API_KEY: KEY });
    const none = String(info.mock.calls[0][0]);
    expect(none).toContain("No call is made yet");
    expect(none).toContain("nothing is sent");
    expect(none).not.toContain("can send an investigation's data");
    validateModelCredentialAtStartup("provider", { MGM_ANTHROPIC_API_KEY: KEY });
    const provider = String(info.mock.calls[1][0]);
    expect(provider).toContain(`can send an investigation's data to ${ANTHROPIC_HOST}, when a person confirms a run`);
    expect(provider).not.toContain("No call is made yet");
    expect(`${none}${provider}`).not.toContain(KEY);
  });

  it("logs an unusable value as an error naming the variable, never the value, and does not throw", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const bad = `${KEY} with spaces`;
    expect(() => validateModelCredentialAtStartup("none", { MGM_ANTHROPIC_API_KEY: bad })).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);
    const logged = String(error.mock.calls[0][0]);
    expect(logged).toBe("[mgm] MGM_ANTHROPIC_API_KEY is not a usable key; MGM's own assistant has no model provider.");
    expect(logged).not.toContain(KEY);
    expect(info).not.toHaveBeenCalled();
  });

  it("names the model in the notice for a usable key and says nothing of it for an unset one", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    validateModelCredentialAtStartup("provider", { MGM_ANTHROPIC_API_KEY: KEY, MGM_ANTHROPIC_MODEL: "claude-opus-5-5" });
    expect(String(info.mock.calls[0][0])).toContain("with the model claude-opus-5-5.");
    validateModelCredentialAtStartup("provider", { MGM_ANTHROPIC_API_KEY: KEY });
    expect(String(info.mock.calls[1][0])).toContain(`with the model ${DEFAULT_MODEL}.`);
    validateModelCredentialAtStartup("provider", {});
    expect(info).toHaveBeenCalledTimes(2);
  });

  it("logs a model name that cannot be one as an error naming the variable, never the value, and no notice", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const bad = `${KEY} not a model`;
    expect(() => validateModelCredentialAtStartup("provider", { MGM_ANTHROPIC_API_KEY: KEY, MGM_ANTHROPIC_MODEL: bad })).not.toThrow();
    expect(String(error.mock.calls[0][0])).toBe(`[mgm] ${MODEL_NAME_VARIABLE} is not a usable model name; MGM's own assistant has no model provider.`);
    expect(String(error.mock.calls[0][0])).not.toContain("not a model");
    expect(info).not.toHaveBeenCalled();
    // With no key the setting is not looked at: the key's own state is the only thing said.
    validateModelCredentialAtStartup("provider", { MGM_ANTHROPIC_MODEL: bad });
    expect(error).toHaveBeenCalledTimes(1);
  });
});
