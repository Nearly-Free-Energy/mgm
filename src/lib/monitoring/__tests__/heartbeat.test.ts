/**
 * The monitoring heartbeat (../heartbeat.ts; RFC #454 § 6): optional, one
 * GET with no credentials in the URL, never logged, never thrown.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MONITORING_HEARTBEAT_ENV, requestMonitoringHeartbeat } from "../heartbeat";

const SECRET_URL = "https://uptime.example.test/ping/token-abc123";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("requestMonitoringHeartbeat", () => {
  it("requests nothing when the deployment sets no URL", async () => {
    const fetcher = vi.fn();
    expect(await requestMonitoringHeartbeat({}, fetcher)).toBe("not_configured");
    expect(await requestMonitoringHeartbeat({ [MONITORING_HEARTBEAT_ENV]: "  " }, fetcher)).toBe("not_configured");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends one GET to the URL, follows no redirect and gives up after its time limit", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 200 }));
    expect(await requestMonitoringHeartbeat({ [MONITORING_HEARTBEAT_ENV]: SECRET_URL }, fetcher)).toBe("sent");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(SECRET_URL);
    expect(init).toMatchObject({ method: "GET", redirect: "manual" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses a URL that is not https (but for a local host) or carries credentials, and never logs it", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetcher = vi.fn(async () => new Response(null, { status: 200 }));
    for (const url of ["http://uptime.example.test/ping", "https://user:pw@uptime.example.test/ping", "ftp://x.test/", "not a url"]) {
      expect(await requestMonitoringHeartbeat({ [MONITORING_HEARTBEAT_ENV]: url }, fetcher), url).toBe("invalid_url");
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(await requestMonitoringHeartbeat({ [MONITORING_HEARTBEAT_ENV]: "http://localhost:9999/ping" }, fetcher)).toBe("sent");
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/uptime\.example|user:pw/);
  });

  it("answers a refused or failed request without throwing or logging the URL or the answer", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = vi.fn(async () => new Response("token-abc123 is wrong", { status: 404 }));
    expect(await requestMonitoringHeartbeat({ [MONITORING_HEARTBEAT_ENV]: SECRET_URL }, refused)).toBe("failed");
    const thrown = vi.fn(async () => {
      throw new TypeError(`fetch failed for ${SECRET_URL}`);
    });
    expect(await requestMonitoringHeartbeat({ [MONITORING_HEARTBEAT_ENV]: SECRET_URL }, thrown)).toBe("failed");
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/token-abc123/);
  });
});
