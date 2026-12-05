/**
 * Server-start validation (#46): register() warns about names retired after
 * v0.0.2 (#79), validates MGM_APP_URL, MGM_GUI, MGM_METERING_FIXTURES,
 * MGM_ANTHROPIC_API_KEY, MGM_CLIENT_TOKENS and the Supabase runtime configuration on the Node.js
 * runtime, and does nothing
 * during `next build` or on the Edge runtime.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ASSISTED_RUN_DESTINATION } from "@/lib/operations/surface/assist-notice";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function loadRegister() {
  vi.resetModules();
  return (await import("../../instrumentation")).register;
}

function stubValid() {
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("NEXT_PHASE", "");
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", "https://alpha.example.test");
  vi.stubEnv("MGM_PUBLIC_SUPABASE_ANON_KEY", "sb_publishable_alpha");
  vi.stubEnv("MGM_PUBLIC_SUPABASE_COOKIE_NAME", "");
  vi.stubEnv("SUPABASE_INTERNAL_URL", "");
  vi.stubEnv("MGM_APP_URL", "https://mgm.example.org");
  vi.stubEnv("MGM_GUI", "");
  vi.stubEnv("MGM_METERING_FIXTURES", "");
  vi.stubEnv("MGM_ANTHROPIC_API_KEY", "");
  vi.stubEnv("MGM_CLIENT_TOKENS", "");
  for (const name of [
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    "NEXT_PUBLIC_SUPABASE_COOKIE_NAME",
    "NEXT_PUBLIC_APP_URL",
    "NEXT_PUBLIC_PAYMENT_CALLBACK_URL",
  ]) {
    vi.stubEnv(name, "");
  }
}

describe("instrumentation register()", () => {
  it("accepts a valid configuration at server start, without warnings", async () => {
    stubValid();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect((await loadRegister())()).resolves.toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("logs an error naming MGM_APP_URL and does not throw on an invalid value", async () => {
    stubValid();
    vi.stubEnv("MGM_APP_URL", "http://mgm.example.org");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect((await loadRegister())()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    const logged = String(error.mock.calls[0][0]);
    expect(logged).toMatch(/MGM_APP_URL must use https/);
    expect(logged).not.toContain("mgm.example.org");
    error.mockRestore();
  });

  it("logs an error naming MGM_GUI and does not throw on a name no GUI has", async () => {
    stubValid();
    vi.stubEnv("MGM_GUI", "sk_live_not_a_gui");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect((await loadRegister())()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    const logged = String(error.mock.calls[0][0]);
    expect(logged).toContain("MGM_GUI names no installed GUI. Installed: gridtop.");
    expect(logged).not.toContain("sk_live_not_a_gui");
    error.mockRestore();
  });

  it("accepts MGM_GUI naming an installed GUI", async () => {
    stubValid();
    vi.stubEnv("MGM_GUI", "gridtop");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect((await loadRegister())()).resolves.toBeUndefined();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("logs an invalid MGM_METERING_FIXTURES naming the variable and does not throw", async () => {
    stubValid();
    vi.stubEnv("MGM_METERING_FIXTURES", "sk_live_not_a_switch");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect((await loadRegister())()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    const logged = String(error.mock.calls[0][0]);
    expect(logged).toContain("MGM_METERING_FIXTURES must be on or off; synthetic site data stays off.");
    expect(logged).not.toContain("sk_live_not_a_switch");
    error.mockRestore();
  });

  it("warns once when MGM_METERING_FIXTURES is on", async () => {
    stubValid();
    vi.stubEnv("MGM_METERING_FIXTURES", "on");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect((await loadRegister())()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/MGM_METERING_FIXTURES is on/);
    warn.mockRestore();
  });

  it("logs an unusable MGM_ANTHROPIC_API_KEY naming the variable, never the value, and does not throw", async () => {
    stubValid();
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", "sk-synthetic not a key");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect((await loadRegister())()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    const logged = String(error.mock.calls[0][0]);
    expect(logged).toContain("MGM_ANTHROPIC_API_KEY is not a usable key");
    expect(logged).not.toContain("sk-synthetic");
    error.mockRestore();
  });

  it("notes once that a usable MGM_ANTHROPIC_API_KEY is set, naming the host and never the value", async () => {
    stubValid();
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", "sk-synthetic-usable-key");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect((await loadRegister())()).resolves.toBeUndefined();
    expect(info).toHaveBeenCalledTimes(1);
    const logged = String(info.mock.calls[0][0]);
    expect(logged).toContain("api.anthropic.com");
    // The line follows the step's destination: while nothing is sent it says no call is made yet.
    expect(logged).toContain(ASSISTED_RUN_DESTINATION === "none" ? "No call is made yet" : "when a person confirms a run");
    expect(logged).not.toContain("sk-synthetic");
    expect(error).not.toHaveBeenCalled();
    info.mockRestore();
    error.mockRestore();
  });

  it("logs an MGM_CLIENT_TOKENS that is neither on nor off, naming the variable and not the value, and does not throw", async () => {
    stubValid();
    vi.stubEnv("MGM_CLIENT_TOKENS", "sk_live_not_a_switch");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect((await loadRegister())()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    const logged = String(error.mock.calls[0][0]);
    expect(logged).toContain("MGM_CLIENT_TOKENS must be on or off; client tokens are refused until it is.");
    expect(logged).not.toContain("sk_live_not_a_switch");
    error.mockRestore();
  });

  it.each(["", "on", "ON", "1", "true", "off", "0", "false"])(
    "logs nothing for MGM_CLIENT_TOKENS=%j",
    async (value) => {
      stubValid();
      vi.stubEnv("MGM_CLIENT_TOKENS", value);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await expect((await loadRegister())()).resolves.toBeUndefined();
      expect(error).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      error.mockRestore();
      warn.mockRestore();
    },
  );

  it("rejects register() on missing Supabase settings", async () => {
    stubValid();
    vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("MGM_PUBLIC_SUPABASE_ANON_KEY", "");
    await expect((await loadRegister())()).rejects.toThrow(/MGM_PUBLIC_SUPABASE_URL/);
  });

  it("names each retired variable still set, then fails on the missing MGM_ names", async () => {
    stubValid();
    vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("MGM_PUBLIC_SUPABASE_ANON_KEY", "");
    vi.stubEnv("MGM_APP_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://legacy.example.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "sb_publishable_legacy");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://legacy.example.org");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect((await loadRegister())()).rejects.toThrow(
      /Missing required runtime configuration: MGM_PUBLIC_SUPABASE_URL, MGM_PUBLIC_SUPABASE_ANON_KEY\./
    );
    const logged = warn.mock.calls.map((call) => String(call[0]));
    expect(logged).toEqual([
      expect.stringMatching(/NEXT_PUBLIC_SUPABASE_URL is set but no longer read; set MGM_PUBLIC_SUPABASE_URL/),
      expect.stringMatching(/NEXT_PUBLIC_SUPABASE_ANON_KEY is set but no longer read; set MGM_PUBLIC_SUPABASE_ANON_KEY/),
      expect.stringMatching(/NEXT_PUBLIC_APP_URL is set but no longer read; set MGM_APP_URL/),
      expect.stringContaining("MGM_APP_URL is not set"),
    ]);
    expect(logged.join("\n")).not.toMatch(/legacy\.example|sb_publishable_legacy/);
    warn.mockRestore();
  });

  it("skips validation during next build and on the Edge runtime", async () => {
    stubValid();
    vi.stubEnv("MGM_APP_URL", "not a url");
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    await expect((await loadRegister())()).resolves.toBeUndefined();
    vi.stubEnv("NEXT_PHASE", "");
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await expect((await loadRegister())()).resolves.toBeUndefined();
  });
});
