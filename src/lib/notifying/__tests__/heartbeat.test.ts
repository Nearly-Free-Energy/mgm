/**
 * The delivery heartbeat (NTF 2, #469; RFC #454 § 6): MGM_NOTIFYING_HEARTBEAT_URL,
 * requested with a plain GET when set to an http(s) URL, never throwing.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { NOTIFYING_HEARTBEAT_ENV, notifyingHeartbeatUrl, requestNotifyingHeartbeat } from "../heartbeat";

const env = (value: string | undefined) => ({ [NOTIFYING_HEARTBEAT_ENV]: value });

describe("notifyingHeartbeatUrl", () => {
  it("is null when unset or blank", () => {
    expect(notifyingHeartbeatUrl(env(undefined))).toBeNull();
    expect(notifyingHeartbeatUrl(env("  "))).toBeNull();
  });

  it("takes an http(s) URL, trimmed", () => {
    expect(notifyingHeartbeatUrl(env(" https://hc.example.test/ping/abc \n"))).toBe("https://hc.example.test/ping/abc");
  });

  it("refuses anything else, logging without the value", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const value of ["ftp://hc.example.test/x", "not a url", "javascript:alert(1)", "file:///etc/passwd"]) {
      expect(notifyingHeartbeatUrl(env(value)), value).toBeNull();
    }
    for (const [message] of warn.mock.calls) expect(String(message)).not.toMatch(/example|alert|passwd/);
    warn.mockRestore();
  });
});

describe("requestNotifyingHeartbeat", () => {
  it("sends one GET with no body, and answers that it went out", async () => {
    const fetchImpl = vi.fn(async () => new Response("ok"));
    expect(await requestNotifyingHeartbeat({ env: env("https://hc.example.test/ping"), fetchImpl })).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://hc.example.test/ping");
    expect(init).toMatchObject({ method: "GET", redirect: "manual" });
    expect(init.body).toBeUndefined();
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends nothing when none is configured", async () => {
    const fetchImpl = vi.fn();
    expect(await requestNotifyingHeartbeat({ env: env(undefined), fetchImpl })).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("never throws when the outside check cannot be reached", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => {
      throw new Error("unreachable");
    });
    await expect(requestNotifyingHeartbeat({ env: env("https://hc.example.test/ping"), fetchImpl })).resolves.toBe(true);
    warn.mockRestore();
  });
});
