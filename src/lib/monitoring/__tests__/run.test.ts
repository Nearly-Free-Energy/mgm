/**
 * One run of the monitoring-evaluate job (../run.ts; RFC #454 § 5.1, § 5.3,
 * § 5.4, § 8 "The routes"), with the database and the site reads faked:
 * retention first and whatever the plugin's state; organizations one at a
 * time; a failed read is an input, not a failed run; a microgrid that
 * cannot be evaluated is failed, marked attempted, and the run goes on; a
 * skipped one is marked too; the time bound defers the rest; a stale
 * evaluation writes nothing; and a notice that does not parse never reaches
 * apply.
 */
import { describe, expect, it, vi } from "vitest";
import type { SiteNowRead } from "@/lib/metering/site-reader";
import { monitoringIncidentTopic } from "../incident-topic";
import type { ApplyAnswer, DueMicrogrid } from "../infrastructure/worker-repository";
import { BUNDLED_DETECTORS } from "../registry";
import { runMonitoringEvaluate, type MonitoringRunDeps, type OrganizationWork } from "../run";
import type { Detector, DetectorState } from "../types";

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const mg = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const T = Date.UTC(2026, 11, 9, 9, 0);

const due = (n: number, org = ORG_A, over: Partial<DueMicrogrid> = {}): DueMicrogrid => ({
  microgridId: mg(n),
  orgId: org,
  labels: { microgridName: `Site ${n}`, timeZone: "Africa/Kampala" },
  turnedOnAt: null,
  conditions: [],
  rules: [],
  ...over,
});

const applied = (over: Partial<ApplyAnswer> = {}): ApplyAnswer => ({
  disposition: "applied",
  opened: 0,
  escalated: 0,
  resolved: 0,
  unchecked: 0,
  notices: 0,
  ...over,
});

const read = (site = true): SiteNowRead =>
  site
    ? { status: "read", gatewayEdgeIds: [], meterDeviceIds: [], site: { readAt: T, gateways: [], grid: {}, battery: {}, meters: [] } }
    : { status: "unreadable", gatewayEdgeIds: [], meterDeviceIds: [] };

function harness(o: {
  due?: DueMicrogrid[];
  reads?: Record<string, SiteNowRead | Error>;
  applies?: Record<string, ApplyAnswer | Error>;
  refuse?: Record<string, string>;
  deadline?: number;
  clock?: () => number;
  retain?: () => Promise<{ deleted: number; oldestEligibleSeconds: number | null }>;
}) {
  const calls: string[] = [];
  const readOptions: Record<string, unknown> = {};
  const work = (org: string): OrganizationWork => ({
    siteReader: {
      readSiteNow: vi.fn(async (id: string, options?: unknown) => {
        calls.push(`read ${id}`);
        readOptions[id] = options;
        const answer = o.reads?.[id] ?? read();
        if (answer instanceof Error) throw answer;
        return answer;
      }),
    },
    worker: {
      apply: vi.fn(async ({ microgridId, evaluations }) => {
        calls.push(`apply ${microgridId} ${evaluations.length}`);
        const answer = o.applies?.[microgridId] ?? applied();
        if (answer instanceof Error) throw answer;
        return answer;
      }),
      markAttempt: vi.fn(async (id: string) => {
        calls.push(`mark ${id} (${org.slice(0, 1)})`);
        return 1;
      }),
    },
  });
  const deps: MonitoringRunDeps = {
    repository: {
      retain: vi.fn(async () => {
        calls.push("retain");
        return o.retain ? o.retain() : { deleted: 2, oldestEligibleSeconds: null };
      }),
      due: vi.fn(async () => {
        calls.push("due");
        return o.due ?? [];
      }),
    },
    withOrganization: vi.fn(async (org, ids, run) => {
      calls.push(`open ${org.slice(0, 1)} ${ids.length}`);
      const reason = o.refuse?.[org];
      if (reason) return { ok: false as const, reason };
      try {
        await run(work(org));
        return { ok: true as const };
      } finally {
        calls.push(`dispose ${org.slice(0, 1)}`);
      }
    }),
    detectors: Object.values(BUNDLED_DETECTORS) as Detector<unknown>[],
    topic: monitoringIncidentTopic,
    deadline: o.deadline ?? Number.MAX_SAFE_INTEGER,
    now: o.clock ?? (() => T),
    newIncidentId: () => "99999999-9999-4999-8999-999999999999",
  };
  return { deps, calls, readOptions };
}

describe("runMonitoringEvaluate", () => {
  it("asks for the tenants' meters only on a microgrid where meter-voltage runs", async () => {
    const levels = { warnV: 207, criticalV: 196, restoreV: 216, confirmations: 3, quietMinutes: 30 };
    const { deps, readOptions } = harness({
      due: [
        // No rule: meter-voltage has no defaults, so it does not run; gateway-offline does.
        due(1),
        due(2, ORG_A, { rules: [{ detector: "meter-voltage", enabled: true, params: levels }] }),
        due(3, ORG_A, { rules: [{ detector: "meter-voltage", enabled: false, params: levels }] }),
        // Stored levels its own check refuses turn it off too.
        due(4, ORG_A, { rules: [{ detector: "meter-voltage", enabled: true, params: { ...levels, criticalV: 210 } }] }),
      ],
    });
    await runMonitoringEvaluate(deps);
    expect(Object.fromEntries(Object.entries(readOptions).map(([id, options]) => [id, (options as { meters?: boolean }).meters]))).toEqual({
      [mg(1)]: false,
      [mg(2)]: true,
      [mg(3)]: false,
      [mg(4)]: false,
    });
  });

  it("runs retention first, even when nothing is due, and succeeds", async () => {
    const { deps, calls } = harness({ retain: async () => ({ deleted: 3, oldestEligibleSeconds: 120 }) });
    const result = await runMonitoringEvaluate(deps);
    expect(calls).toEqual(["retain", "due"]);
    expect(result).toMatchObject({ outcome: "succeeded", counts: { incidents_deleted: 3, oldest_eligible_seconds: 120, microgrids_checked: 0 } });
    expect(result.counts).not.toHaveProperty("oldest_eligible_seconds", null);
  });

  it("works one organization at a time, in the order due, each in its own scope disposed after it", async () => {
    const { deps, calls } = harness({ due: [due(1), due(2), due(3, ORG_B)] });
    const result = await runMonitoringEvaluate(deps);
    expect(calls.filter((c) => !c.startsWith("retain") && c !== "due")).toEqual([
      "open a 2",
      `read ${mg(1)}`,
      `apply ${mg(1)} 2`,
      `read ${mg(2)}`,
      `apply ${mg(2)} 2`,
      "dispose a",
      "open b 1",
      `read ${mg(3)}`,
      `apply ${mg(3)} 2`,
      "dispose b",
    ]);
    expect(result).toMatchObject({ outcome: "succeeded", counts: { microgrids_checked: 3 } });
  });

  it("evaluates an unreadable backend as a reading, not a failure, and counts what apply did", async () => {
    const twoDown: DetectorState = {
      open: null,
      run: { toward: "open", count: 2, depth: 1, since: T - 4 * 60_000 },
      lastAt: T - 2 * 60_000,
      lastUsableAt: T - 2 * 60_000,
      resolvedAt: null,
    };
    const { deps } = harness({
      due: [
        due(1, ORG_A, {
          conditions: [
            { detector: "gateway-offline", subjectEdgeId: null, subjectDeviceId: null, state: twoDown, readEvaluatedAt: "x", openIncidentId: null },
          ],
        }),
      ],
      reads: { [mg(1)]: read(false) },
      applies: { [mg(1)]: applied({ opened: 1, notices: 1 }) },
    });
    const result = await runMonitoringEvaluate(deps);
    expect(result).toMatchObject({
      outcome: "succeeded",
      counts: { microgrids_checked: 1, microgrids_unreadable: 1, incidents_opened: 1, notices_handed_over: 1, microgrids_failed: 0 },
    });
  });

  it("fails a microgrid whose apply raises, marks it attempted and goes on; the run settles failed", async () => {
    const { deps, calls } = harness({
      due: [due(1), due(2)],
      applies: { [mg(1)]: Object.assign(new Error("refused"), { code: "worker_lease_not_live" }) },
    });
    const result = await runMonitoringEvaluate(deps);
    expect(calls).toContain(`mark ${mg(1)} (a)`);
    expect(calls).toContain(`apply ${mg(2)} 2`);
    expect(result).toEqual({
      outcome: "failed",
      errorCode: "microgrid_failed",
      counts: expect.objectContaining({ microgrids_failed: 1, microgrids_checked: 1 }),
    });
  });

  it("counts a skipped read as skipped and marks it attempted; a failed read of MGM's own as failed; a read past the time bound as deferred", async () => {
    const { deps, calls } = harness({
      due: [due(1), due(2), due(3), due(4)],
      reads: {
        [mg(1)]: { status: "skipped", reason: "metering_off" },
        [mg(2)]: { status: "failed", reason: "unavailable" },
        [mg(3)]: { status: "failed", reason: "time_bound" },
        [mg(4)]: new Error("a fault"),
      },
    });
    const result = await runMonitoringEvaluate(deps);
    expect(calls.filter((c) => c.startsWith("mark"))).toEqual([`mark ${mg(1)} (a)`, `mark ${mg(2)} (a)`, `mark ${mg(4)} (a)`]);
    expect(calls.some((c) => c.startsWith("apply"))).toBe(false);
    expect(result.counts).toMatchObject({ microgrids_skipped: 1, microgrids_failed: 2, microgrids_deferred: 1 });
    expect(result.outcome).toBe("failed");
  });

  it("does not read a microgrid on which no detector runs, applies it with no evaluation, and still reads one with a rule on", async () => {
    const gatewayOff = { detector: "gateway-offline", enabled: false, params: { confirmations: 3, quietMinutes: 30 } };
    const gridOff = { detector: "grid-outage", enabled: false, params: { floorV: 50, restoreV: 100, confirmations: 3, quietMinutes: 30 } };
    const { deps, calls } = harness({
      due: [due(1, ORG_A, { rules: [gatewayOff, gridOff] }), due(2, ORG_A, { rules: [gatewayOff] })],
      // Its read would have failed MGM's own way, which fails a run.
      reads: { [mg(1)]: { status: "failed", reason: "unavailable" } },
    });
    const result = await runMonitoringEvaluate(deps);
    expect(calls.filter((c) => !c.startsWith("retain") && c !== "due")).toEqual([
      "open a 2",
      // No read; applied with nothing to evaluate, which moves it to the back.
      `apply ${mg(1)} 0`,
      `read ${mg(2)}`,
      // grid-outage on its defaults: one evaluation, for the site.
      `apply ${mg(2)} 1`,
      "dispose a",
    ]);
    expect(result).toMatchObject({
      outcome: "succeeded",
      counts: { microgrids_skipped: 1, microgrids_checked: 1, microgrids_failed: 0 },
    });
  });

  it("closes the incidents a microgrid with every rule off left open from before Monitoring was turned on, without reading it", async () => {
    const gatewayOff = { detector: "gateway-offline", enabled: false, params: { confirmations: 3, quietMinutes: 30 } };
    const gridOff = { detector: "grid-outage", enabled: false, params: { floorV: 50, restoreV: 100, confirmations: 3, quietMinutes: 30 } };
    const turnedOnAt = new Date(T - 60_000).toISOString();
    const { deps, calls } = harness({
      due: [due(1, ORG_A, { turnedOnAt, rules: [gatewayOff, gridOff] })],
      // fn_monitoring_apply's header item 4e: the held-over incident ends as unchecked.
      applies: { [mg(1)]: applied({ unchecked: 1 }) },
    });
    const result = await runMonitoringEvaluate(deps);
    expect(calls.filter((c) => !c.startsWith("retain") && c !== "due")).toEqual(["open a 1", `apply ${mg(1)} 0`, "dispose a"]);
    expect(deps.withOrganization).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      outcome: "succeeded",
      counts: { microgrids_skipped: 1, microgrids_checked: 0, incidents_unchecked: 1 },
    });
  });

  it("takes no work from an organization whose plugin is off, and defers what does not fit the time bound", async () => {
    let clock = T;
    const { deps } = harness({
      due: [due(1, ORG_B), due(2), due(3)],
      refuse: { [ORG_B]: "plugin_off" },
      deadline: T + 1000,
      clock: () => clock,
    });
    const original = deps.withOrganization;
    deps.withOrganization = async (org, ids, run) =>
      original(org, ids, async (work) => {
        const read = work.siteReader.readSiteNow;
        await run({
          ...work,
          siteReader: {
            readSiteNow: async (id, options) => {
              const answer = await read(id, options);
              clock = T + 2000; // the read used up the time bound
              return answer;
            },
          },
        });
      });
    const result = await runMonitoringEvaluate(deps);
    expect(result.counts).toMatchObject({ microgrids_skipped: 1, microgrids_checked: 1, microgrids_deferred: 1 });
    expect(result.outcome).toBe("succeeded");
  });

  it("writes nothing for a stale evaluation or one whose plugin went off, without failing the run", async () => {
    const { deps } = harness({
      due: [due(1), due(2)],
      applies: { [mg(1)]: applied({ disposition: "stale" }), [mg(2)]: applied({ disposition: "plugin_off" }) },
    });
    const result = await runMonitoringEvaluate(deps);
    expect(result).toMatchObject({ outcome: "succeeded", counts: { microgrids_stale: 1, microgrids_skipped: 1, microgrids_checked: 0 } });
  });

  it("never applies an evaluation whose notice does not parse against the topic's shape", async () => {
    const twoDown: DetectorState = {
      open: null,
      run: { toward: "open", count: 2, depth: 1, since: T - 4 * 60_000 },
      lastAt: T - 2 * 60_000,
      lastUsableAt: T - 2 * 60_000,
      resolvedAt: null,
    };
    const { deps, calls } = harness({
      due: [
        due(1, ORG_A, {
          // A name the labels' shape refuses (blank).
          labels: { microgridName: "  ", timeZone: "Africa/Kampala" },
          conditions: [
            { detector: "gateway-offline", subjectEdgeId: null, subjectDeviceId: null, state: twoDown, readEvaluatedAt: "x", openIncidentId: null },
          ],
        }),
      ],
      reads: { [mg(1)]: read(false) },
    });
    const result = await runMonitoringEvaluate(deps);
    expect(calls.some((c) => c.startsWith("apply"))).toBe(false);
    expect(calls).toContain(`mark ${mg(1)} (a)`);
    expect(result).toMatchObject({ outcome: "failed", errorCode: "microgrid_failed", counts: { microgrids_failed: 1 } });
  });

  it("hands the covered meters to the plan, and applies a meter's transition, which has no notice to parse (#474)", async () => {
    const METER = "77777777-7777-4777-8777-777777777777";
    const meters: Detector<unknown> = {
      name: "meters-test",
      defaults: {},
      checkParams: (raw) => ({ ok: true, params: raw }),
      subjects: ({ meterDeviceIds }) => meterDeviceIds.map((deviceId) => ({ kind: "meter" as const, deviceId })),
      evaluate: ({ reading }) => ({
        state: { open: { depth: 1, severity: "warn", openedAt: reading.at, since: reading.at }, run: null, lastAt: reading.at, lastUsableAt: reading.at, resolvedAt: null },
        transition: { kind: "opened", severity: "warn", at: reading.at, since: reading.at, facts: { readings: 2 } },
      }),
    };
    const { deps, calls } = harness({
      due: [due(1)],
      reads: { [mg(1)]: { status: "read", gatewayEdgeIds: [], meterDeviceIds: [METER], site: { readAt: T, gateways: [], grid: {}, battery: {}, meters: [] } } },
    });
    deps.detectors = [meters];
    const applies: unknown[] = [];
    const original = deps.withOrganization;
    deps.withOrganization = (org, ids, run) =>
      original(org, ids, (services) =>
        run({
          ...services,
          worker: {
            ...services.worker,
            apply: vi.fn(async (input) => {
              applies.push(input.evaluations);
              return services.worker.apply(input);
            }),
          },
        })
      );
    const result = await runMonitoringEvaluate(deps);
    expect(calls).toContain(`apply ${mg(1)} 1`);
    expect(applies).toEqual([[expect.objectContaining({ subjectDeviceId: METER, transition: expect.objectContaining({ kind: "opened", noticeFacts: null }) })]]);
    expect(result.outcome).toBe("succeeded");
  });

  it("fails the run when retention fails, and still evaluates; when the due read fails it stops there", async () => {
    const failingRetain = harness({ due: [due(1)], retain: async () => Promise.reject(new Error("x")) });
    const first = await runMonitoringEvaluate(failingRetain.deps);
    expect(first).toMatchObject({ outcome: "failed", errorCode: "retain_failed", counts: { microgrids_checked: 1 } });

    const failingDue = harness({});
    (failingDue.deps.repository.due as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("x"));
    const second = await runMonitoringEvaluate(failingDue.deps);
    expect(second).toMatchObject({ outcome: "failed", errorCode: "due_failed" });
    expect(failingDue.deps.withOrganization).not.toHaveBeenCalled();
  });

  it("counts an organization whose scope does not open as failed, and one whose scope fails to dispose only once", async () => {
    const { deps } = harness({ due: [due(1), due(2, ORG_B)] });
    const original = deps.withOrganization;
    deps.withOrganization = async (org, ids, run) => {
      if (org === ORG_A) throw new Error("load failed");
      await original(org, ids, run);
      throw new Error("dispose failed");
    };
    const result = await runMonitoringEvaluate(deps);
    expect(result.counts).toMatchObject({ microgrids_failed: 1, microgrids_checked: 1 });
    expect(result).toMatchObject({ outcome: "failed", errorCode: "microgrid_failed" });
  });
});
