import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ANTHROPIC_HOST,
  MODEL_CREDENTIAL_VARIABLE,
  readModelCredential,
  validateModelCredentialAtStartup,
} from "../model-provider";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const KEY = "sk-synthetic-0123456789abcdef";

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
});
