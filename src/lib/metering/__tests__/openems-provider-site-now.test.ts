import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getMicrogridEmsConfig } = vi.hoisted(() => ({
  getMicrogridEmsConfig: vi.fn(async (): Promise<{ type: "direct_url"; url: string } | null> => ({
    type: "direct_url",
    url: "https://openems.example.test",
  })),
}));

vi.mock("@/lib/openems/config", () => ({ getMicrogridEmsConfig }));

import { MeteringError } from "../errors";
import { OpenEmsError } from "@/lib/openems/errors";
import { BATTERY_IDLE_W, OpenEmsMeteringProvider, SITE_NOW_TIMEOUT_MS } from "../openems-provider";
import type { SiteNowRequest, SiteNowSources } from "../types";

const PILOT_ENV = [
  "MGM_OPENEMS_MICROGRID_ID",
  "MGM_OPENEMS_URL",
  "MGM_OPENEMS_USERNAME",
  "MGM_OPENEMS_PASSWORD",
] as const;
const initialEnv = Object.fromEntries(PILOT_ENV.map((name) => [name, process.env[name]]));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const result = (value: unknown) => json({ jsonrpc: "2.0", id: "x", result: value });

type Sent = { method: string; params: Record<string, unknown> };
const sent = (init: RequestInit | undefined): Sent => {
  const body = JSON.parse(init?.body as string);
  return { method: body.method, params: body.params };
};

/**
 * A synthetic backend: `online` answers getEdgesStatus, `values` answers
 * getEdgesChannelsValues per edge; an edge in `failValues` fails its values.
 */
function backend(o: {
  online: Record<string, boolean>;
  values?: Record<string, Record<string, number | null | string>>;
  failValues?: string[];
}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const { method, params } = sent(init);
    if (method === "getEdgesStatus") {
      return result(Object.fromEntries(Object.entries(o.online).map(([id, online]) => [id, { online }])));
    }
    if (method === "getEdgesChannelsValues") {
      const [edgeId] = params.ids as string[];
      if (o.failValues?.includes(edgeId)) return new Response("down", { status: 502 });
      const asked = params.channels as string[];
      const known = o.values?.[edgeId] ?? {};
      return result({ [edgeId]: Object.fromEntries(asked.map((c) => [c, c in known ? known[c] : null])) });
    }
    throw new Error(`unexpected ${method}`);
  });
}

const SOURCES: SiteNowSources = {
  gateways: [
    { edgeId: "mgm-edge-a", edgeOpenemsId: "edge-a" },
    { edgeId: "mgm-edge-b", edgeOpenemsId: "edge-b" },
  ],
  battery: { id: "battery-id", edgeOpenemsId: "edge-a", componentId: "ess0" },
  gridMeter: { id: "grid-id", edgeOpenemsId: "edge-a", componentId: "meter0" },
  meters: [],
};

const request = (sources: Partial<SiteNowSources> = {}): SiteNowRequest => ({
  microgridId: "microgrid-1",
  sources: { ...SOURCES, ...sources },
});

const FULL_VALUES = {
  "meter0/VoltageL1": 231_000,
  "meter0/VoltageL2": 229_500,
  "meter0/VoltageL3": 230_100,
  "ess0/Soc": 64,
  // In mV, as NFE's SRNE driver declares it (SrneEss.BATTERY_VOLTAGE).
  "ess0/BatteryVoltage": 51_200,
  "ess0/ActivePower": -850,
};

const provider = () => new OpenEmsMeteringProvider({} as never);

describe("OpenEmsMeteringProvider.readSiteNow", () => {
  beforeEach(() => {
    for (const name of PILOT_ENV) delete process.env[name];
  });
  afterEach(() => {
    vi.restoreAllMocks();
    getMicrogridEmsConfig.mockClear();
    for (const name of PILOT_ENV) {
      const value = initialEnv[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("asks the status of every gateway, then one values request per online gateway with a device", async () => {
    const fetchSpy = backend({ online: { "edge-a": true, "edge-b": true }, values: { "edge-a": FULL_VALUES } });

    await provider().readSiteNow(request());

    const calls = fetchSpy.mock.calls.map(([, init]) => sent(init));
    expect(calls[0]).toEqual({ method: "getEdgesStatus", params: { edgeIds: ["edge-a", "edge-b"] } });
    expect(calls.slice(1)).toEqual([
      {
        method: "getEdgesChannelsValues",
        params: {
          ids: ["edge-a"],
          channels: [
            "meter0/VoltageL1",
            "meter0/VoltageL2",
            "meter0/VoltageL3",
            "ess0/Soc",
            "ess0/BatteryVoltage",
            "ess0/ActivePower",
          ],
        },
      },
    ]);
  });

  it("answers each value in MGM's units, with its time and the battery's direction", async () => {
    backend({ online: { "edge-a": true, "edge-b": true }, values: { "edge-a": FULL_VALUES } });
    const before = Date.now();

    const now = await provider().readSiteNow(request());

    expect(now.readAt).toBeGreaterThanOrEqual(before);
    const at = expect.any(Number);
    expect(now).toEqual({
      readAt: expect.any(Number),
      gateways: [
        { edgeId: "mgm-edge-a", state: "online", at },
        { edgeId: "mgm-edge-b", state: "online", at },
      ],
      grid: { l1: { value: 231, at }, l2: { value: 229.5, at }, l3: { value: 230.1, at } },
      battery: {
        socPct: { value: 64, at },
        voltageV: { value: 51.2, at },
        powerW: { value: -850, at, direction: "charging" },
      },
      meters: [],
    });
    for (const value of [now.grid.l1, now.battery.socPct, now.battery.powerW]) {
      expect(value!.at).toBeLessThanOrEqual(now.readAt);
    }
  });

  it.each([
    [1200, "discharging"],
    [BATTERY_IDLE_W, "discharging"],
    [-BATTERY_IDLE_W, "charging"],
    [0, "idle"],
    // A resting pack's noise either side of zero is idle, not a direction.
    [1, "idle"],
    [-1, "idle"],
    [BATTERY_IDLE_W - 1, "idle"],
    [-(BATTERY_IDLE_W - 1), "idle"],
  ])("reads a battery power of %d W as %s", async (watts, direction) => {
    backend({ online: { "edge-a": true }, values: { "edge-a": { "ess0/ActivePower": watts } } });
    const now = await provider().readSiteNow(request());
    expect(now.battery.powerW).toMatchObject({ value: watts, direction });
  });

  it("leaves a value the source did not give absent, never zero", async () => {
    backend({
      online: { "edge-a": true, "edge-b": true },
      // A single-phase meter, a charge the source sent as text, and no power.
      values: { "edge-a": { "meter0/VoltageL1": 0, "meter0/VoltageL2": null, "ess0/Soc": "64" } },
    });

    const now = await provider().readSiteNow(request());

    // A 0 V phase the source gave is a reading; a phase it did not give is not.
    expect(now.grid).toEqual({ l1: { value: 0, at: expect.any(Number) } });
    expect(now.battery).toEqual({});
    expect("l2" in now.grid).toBe(false);
  });

  it("gives no battery values for a gateway with its battery disabled", async () => {
    backend({
      online: { "edge-a": true, "edge-b": true },
      values: { "edge-a": { "meter0/VoltageL1": 230_000, "ess0/Soc": null, "ess0/BatteryVoltage": null, "ess0/ActivePower": null } },
    });

    const now = await provider().readSiteNow(request());

    expect(now.battery).toEqual({});
    expect(now.grid.l1?.value).toBe(230);
  });

  it("reports an offline gateway and asks it for no values", async () => {
    const fetchSpy = backend({ online: { "edge-a": false, "edge-b": true }, values: { "edge-a": FULL_VALUES } });

    const now = await provider().readSiteNow(request());

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(now.gateways.map((g) => [g.edgeId, g.state])).toEqual([
      ["mgm-edge-a", "offline"],
      ["mgm-edge-b", "online"],
    ]);
    expect(now.grid).toEqual({});
    expect(now.battery).toEqual({});
  });

  it("counts a gateway the backend does not know as offline", async () => {
    backend({ online: { "edge-a": true } });
    const now = await provider().readSiteNow(request());
    expect(now.gateways.find((g) => g.edgeId === "mgm-edge-b")?.state).toBe("offline");
  });

  it("reads each device on its own gateway", async () => {
    const fetchSpy = backend({
      online: { "edge-a": true, "edge-b": true },
      values: { "edge-a": { "ess0/Soc": 50 }, "edge-b": { "meter0/VoltageL1": 230_000 } },
    });

    const now = await provider().readSiteNow(request({
      gridMeter: { id: "grid-id", edgeOpenemsId: "edge-b", componentId: "meter0" },
    }));

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(now.grid.l1?.value).toBe(230);
    expect(now.battery.socPct?.value).toBe(50);
  });

  describe("the house meters' voltage (MON 7, #474)", () => {
    const METERS = [
      { id: "house-1", edgeOpenemsId: "edge-a", componentId: "meter5" },
      { id: "house-2", edgeOpenemsId: "edge-a", componentId: "meter6" },
      { id: "house-3", edgeOpenemsId: "edge-b", componentId: "meter5" },
      // No component id: not read, but answered, with no voltage.
      { id: "house-4", edgeOpenemsId: "edge-a", componentId: "" },
    ];

    it("asks each meter's three phases in its gateway's one values request", async () => {
      const fetchSpy = backend({ online: { "edge-a": true, "edge-b": true } });
      await provider().readSiteNow(request({ battery: null, gridMeter: null, meters: METERS }));
      const calls = fetchSpy.mock.calls.map(([, init]) => sent(init)).slice(1);
      expect(calls).toEqual(
        expect.arrayContaining([
          {
            method: "getEdgesChannelsValues",
            params: {
              ids: ["edge-a"],
              channels: ["meter5/VoltageL1", "meter5/VoltageL2", "meter5/VoltageL3", "meter6/VoltageL1", "meter6/VoltageL2", "meter6/VoltageL3"],
            },
          },
          {
            method: "getEdgesChannelsValues",
            params: { ids: ["edge-b"], channels: ["meter5/VoltageL1", "meter5/VoltageL2", "meter5/VoltageL3"] },
          },
        ])
      );
      expect(calls).toHaveLength(2);
    });

    it("answers each meter's highest phase, in V, in the order asked, and no voltage for one that gave none", async () => {
      backend({
        online: { "edge-a": true, "edge-b": true },
        values: {
          // A three-phase meter, and a single-phase one whose unused phases read 0 V.
          "edge-a": { "meter5/VoltageL1": 228_400, "meter5/VoltageL2": 231_000, "meter5/VoltageL3": 229_000, "meter6/VoltageL1": 0, "meter6/VoltageL2": 214_500, "meter6/VoltageL3": 0 },
          // A meter the source gave nothing for.
          "edge-b": { "meter5/VoltageL1": null },
        },
      });
      const now = await provider().readSiteNow(request({ battery: null, gridMeter: null, meters: METERS }));
      const at = expect.any(Number);
      expect(now.meters).toEqual([
        { deviceId: "house-1", voltageV: { value: 231, at } },
        { deviceId: "house-2", voltageV: { value: 214.5, at } },
        { deviceId: "house-3" },
        { deviceId: "house-4" },
      ]);
    });

    it("gives no voltage for a meter on an offline gateway, and never zero", async () => {
      backend({
        online: { "edge-a": true, "edge-b": false },
        values: { "edge-a": { "meter5/VoltageL1": 230_000 }, "edge-b": { "meter5/VoltageL1": 230_000 } },
      });
      const now = await provider().readSiteNow(request({ battery: null, gridMeter: null, meters: METERS }));
      expect(now.meters.find((m) => m.deviceId === "house-3")).toEqual({ deviceId: "house-3" });
      expect(now.meters.find((m) => m.deviceId === "house-1")?.voltageV?.value).toBe(230);
    });

    it("answers every meter, with no voltage, for a site with nothing to read", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const now = await provider().readSiteNow(request({ gateways: [], battery: null, gridMeter: null, meters: [METERS[3]] }));
      expect(now.meters).toEqual([{ deviceId: "house-4" }]);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  it("keeps the read when one gateway's values fail, without that gateway's values", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    backend({
      online: { "edge-a": true, "edge-b": true },
      values: { "edge-a": { "ess0/Soc": 50 } },
      failValues: ["edge-b"],
    });

    const now = await provider().readSiteNow(request({
      gridMeter: { id: "grid-id", edgeOpenemsId: "edge-b", componentId: "meter0" },
    }));

    expect(now.grid).toEqual({});
    expect(now.battery.socPct?.value).toBe(50);
    expect(now.gateways.every((g) => g.state === "online")).toBe(true);
  });

  it("fails the read with fixed copy when the backend cannot be read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("<html>bad gateway</html>", { status: 502 }));

    const error = await provider().readSiteNow(request()).catch((e) => e);

    expect(error).toBeInstanceOf(MeteringError);
    expect(error).toMatchObject({
      code: "METERING_UNAVAILABLE",
      message: "OpenEMS could not provide the site's present values. Try again shortly.",
      details: { openemsCode: "OPENEMS_HTTP_ERROR" },
    });
    expect(error.message).not.toContain("openems.example.test");
    expect(log).toHaveBeenCalled();
  });

  it("fails the read when the backend does not answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    await expect(provider().readSiteNow(request())).rejects.toMatchObject({
      code: "METERING_UNAVAILABLE",
      message: "OpenEMS did not answer in time. Try again shortly.",
    });
  });

  it("fails the read when the microgrid has no backend configured", async () => {
    getMicrogridEmsConfig.mockResolvedValueOnce(null);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(provider().readSiteNow(request())).rejects.toMatchObject({ code: "METERING_CONFIGURATION" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reads nothing and decrypts nothing for a site with no gateway and no device", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const now = await provider().readSiteNow(request({ gateways: [], battery: null, gridMeter: null }));
    expect(now).toMatchObject({ gateways: [], grid: {}, battery: {} });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(getMicrogridEmsConfig).not.toHaveBeenCalled();
  });

  /**
   * The read's one deadline, SITE_NOW_TIMEOUT_MS, ended by hand: the deadline
   * signal readSiteNow makes is swapped for one this test aborts once a
   * request is hanging, so no test waits ten seconds (#456's review note 7).
   * `hang` names the method whose request never answers until then.
   */
  function hangingBackend(hang: "getEdgesStatus" | "getEdgesChannelsValues") {
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const made = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms: number) => (ms === SITE_NOW_TIMEOUT_MS ? deadline.signal : timeout(ms)));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const { method, params } = sent(init);
      if (method === hang) {
        const signal = init?.signal;
        return new Promise<Response>((_resolve, reject) => {
          if (!signal) return;
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          setTimeout(() => deadline.abort(new DOMException("The deadline passed", "TimeoutError")), 0);
        });
      }
      if (method === "getEdgesStatus") return result({ "edge-a": { online: true }, "edge-b": { online: true } });
      const [edgeId] = params.ids as string[];
      return result({ [edgeId]: Object.fromEntries((params.channels as string[]).map((c) => [c, FULL_VALUES[c as keyof typeof FULL_VALUES] ?? null])) });
    });
    return made;
  }

  it("ends a hanging status request at the read's deadline, and fails the read as not answering in time", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const made = hangingBackend("getEdgesStatus");
    await expect(provider().readSiteNow(request())).rejects.toMatchObject({
      code: "METERING_UNAVAILABLE",
      message: "OpenEMS did not answer in time. Try again shortly.",
    });
    expect(made).toHaveBeenCalledWith(SITE_NOW_TIMEOUT_MS);
  });

  it("ends hanging values requests at the read's deadline, and keeps the gateways' states without their values", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    hangingBackend("getEdgesChannelsValues");
    const now = await provider().readSiteNow(request());
    expect(now.gateways.map((g) => [g.edgeId, g.state])).toEqual([
      ["mgm-edge-a", "online"],
      ["mgm-edge-b", "online"],
    ]);
    expect(now.grid).toEqual({});
    expect(now.battery).toEqual({});
  });

  it("gives its configuration read the read's deadline, and ends a hanging one at it (#456 review note 4)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => (ms === SITE_NOW_TIMEOUT_MS ? deadline.signal : timeout(ms)));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    // A configuration read (a decrypt, a Keycloak token request) that never
    // answers until its signal ends, as the real ones now do.
    getMicrogridEmsConfig.mockImplementationOnce(
      (...args: unknown[]) =>
        new Promise((_resolve, reject) => {
          const { signal } = (args[2] ?? {}) as { signal?: AbortSignal };
          signal?.addEventListener("abort", () => reject(new OpenEmsError("did not answer in time", "OPENEMS_UNREACHABLE", 503)), { once: true });
          setTimeout(() => deadline.abort(new DOMException("The deadline passed", "TimeoutError")), 0);
        })
    );
    await expect(provider().readSiteNow(request())).rejects.toMatchObject({ code: "METERING_UNAVAILABLE" });
    const [, microgrid, options] = getMicrogridEmsConfig.mock.calls[0] as unknown as [unknown, string, { signal: AbortSignal }];
    expect(microgrid).toBe("microgrid-1");
    expect(options.signal.aborted).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("stops when the caller's signal aborts", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const controller = new AbortController();
    controller.abort();
    await expect(provider().readSiteNow({ ...request(), signal: controller.signal })).rejects.toMatchObject({
      code: "METERING_UNAVAILABLE",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
