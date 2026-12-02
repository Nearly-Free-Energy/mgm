/**
 * The evaluation runner (scripts/evaluation/, #133 A3-13) against a double
 * of the installation built on the real deterministic investigator over the
 * 24 captured cases, which answers as the investigation routes do. The
 * double's assist proposes what the investigator computes, as the scripted
 * double the assist route runs does, so arm 3 here is the plumbing, not a
 * model.
 *
 * - Arm 2 reproduces 24 of 24, and the packet matches the committed golden
 *   file (regenerate with MGM_WRITE_EVALUATION_GOLDEN=1, then read the diff).
 * - A failing run is a record with its stop reason, and the batch carries on.
 * - A refusal before a run (the run cap) is logged, not recorded, and the
 *   next invocation with the same output directory runs it.
 * - What the runner publishes holds no token, id of an investigation or its
 *   evidence, tenant or device name, or any text a route answered with.
 * - The runner starts under plain Node, as `npm run evaluation` runs it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { STOP_REASONS as HARNESS_STOP_REASONS } from "@/lib/assistant/harness/ports";
import { SITE_FIXTURE_SEED } from "@/lib/metering/fixture/site-samples";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import { CASES, type CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import { CASE_KEYS, parseCaseExpectations, readAnswerForm, renderPacket, score, STOP_REASONS, type CaseKey } from "@/lib/operations/evaluation";
import { investigate } from "@/lib/operations/investigator";
import { captureAllCases, type CapturedCase } from "@/lib/operations/investigator/__tests__/case-evidence";
import type { SiteDayResult } from "@/lib/operations/site-day-result";
import { runBatch, type CaseTarget, type Installation, type RouteAnswer, type RunRow } from "../../../scripts/evaluation/batch.ts";
import { caseList, fixtureSeed } from "../../../scripts/evaluation/run.ts";
import { openStore, type FileStore } from "../../../scripts/evaluation/store.ts";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const GOLDEN = path.join(__dirname, "evaluation-packet.golden.md");
const WRITE = process.env.MGM_WRITE_EVALUATION_GOLDEN === "1";
const expectations = parseCaseExpectations(readFileSync(path.join(REPO_ROOT, "docs/investigation-cases.md"), "utf8"));
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const ORG_A = "00000000-0000-4000-8000-0000000c00a0";
const ORG_B = "00000000-0000-4000-8000-0000000c00b0";
/** Text the double puts in every answer, which must never reach a published file. */
const SENTINEL = "SENTINEL words a route answered with";

let cases: Record<CaseId, CapturedCase>;
const dirs: string[] = [];
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
  cases = await captureAllCases();
});
afterAll(() => {
  vi.useRealTimers();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const targets = (): CaseTarget[] =>
  CASES.map((c) => ({
    key: c.id as CaseKey,
    microgridId: `00000000-0000-4000-8000-0000000c00${c.microgrid}`,
    organizationId: c.microgrid === "0a" ? ORG_B : ORG_A,
    date: c.date,
  }));

type Fault = (step: { kind: "start" | "assist"; key: CaseKey; attempt: number; assist: boolean }) => RouteAnswer | "throw" | "throw_after_reserve" | undefined;

/** The installation, as its routes answer: a fresh investigation per start, results the investigator computes on the case's captured evidence. */
class DoubleInstallation implements Installation {
  readonly ids: string[] = [];
  readonly plugins = new Map<string, boolean>([[`${ORG_A}/assistant`, false], [`${ORG_B}/assistant`, false]]);
  readonly cancelled: string[] = [];
  private readonly ops = new Map<string, { key: CaseKey; status: string; result: SiteDayResult | null; run: RunRow | null }>();
  private readonly attempts = new Map<string, number>();
  private counter = 0;
  private clock = 0;
  constructor(private readonly fault: Fault = () => undefined) {}

  private uuid(kind: string) {
    this.counter += 1;
    const id = `00000000-0000-4000-8000-${kind}${String(this.counter).padStart(12 - kind.length, "0")}`;
    this.ids.push(id);
    return id;
  }
  private attempt(kind: string, key: CaseKey) {
    const n = (this.attempts.get(`${kind}/${key}`) ?? 0) + 1;
    this.attempts.set(`${kind}/${key}`, n);
    return n;
  }
  private computed(key: CaseKey) {
    return investigate([{ id: this.uuid("e"), snapshot: cases[key].snapshot }]);
  }
  private answer(status: number, body: Record<string, unknown>): RouteAnswer {
    return { status, body: { message: SENTINEL, ...body } };
  }

  async pluginEnabled(organizationId: string, plugin: string) {
    return this.plugins.get(`${organizationId}/${plugin}`) ?? true;
  }
  async setPlugin(organizationId: string, plugin: string, enabled: boolean) {
    this.plugins.set(`${organizationId}/${plugin}`, enabled);
    return this.answer(200, { plugin: { name: plugin, enabled } });
  }
  async start(target: CaseTarget, assist: boolean) {
    const fault = this.fault({ kind: "start", key: target.key, attempt: this.attempt(`start-${assist}`, target.key), assist });
    if (fault === "throw") throw new Error(SENTINEL);
    if (fault && typeof fault === "object") return fault;
    const id = this.uuid("a");
    if (!assist) {
      this.ops.set(id, { key: target.key, status: "completed", result: this.computed(target.key), run: null });
      return this.answer(201, { investigation_id: id, status: "completed", failure_code: null, outcome: "completed" });
    }
    this.ops.set(id, { key: target.key, status: "running", result: null, run: null });
    return this.answer(201, { investigation_id: id, status: "running", failure_code: null, outcome: "captured" });
  }
  async assist(target: CaseTarget, id: string) {
    const op = this.ops.get(id)!;
    const run: RunRow = { harnessId: "scripted", harnessVersion: "1", modelConfigId: "scripted-echo", status: "completed", toolCalls: 2, inputTokens: 0, outputTokens: 0, costMicro: 0 };
    const fault = this.fault({ kind: "assist", key: target.key, attempt: this.attempt("assist", target.key), assist: true });
    if (fault === "throw_after_reserve") {
      op.run = { ...run, status: "error" };
      throw new Error(SENTINEL);
    }
    if (fault === "throw") throw new Error(SENTINEL);
    if (fault && typeof fault === "object") {
      if (fault.body.outcome === "stopped") op.run = { ...run, status: "stopped_budget", toolCalls: 8 };
      return { status: fault.status, body: { message: SENTINEL, investigation_id: id, ...fault.body } };
    }
    op.status = "completed";
    op.result = this.computed(target.key);
    op.run = run;
    return this.answer(200, { investigation_id: id, status: "completed", failure_code: null, outcome: "completed", run_recorded: true });
  }
  async cancel(_target: CaseTarget, id: string) {
    const op = this.ops.get(id)!;
    op.status = "cancelled";
    this.cancelled.push(op.key);
    return this.answer(200, { investigation_id: id, status: "cancelled" });
  }
  async readInvestigation(id: string) {
    const op = this.ops.get(id);
    return op ? { status: op.status, result: op.result } : null;
  }
  async readRun(id: string) {
    return this.ops.get(id)?.run ?? null;
  }
  async capFreesAt() {
    return "2026-11-26T00:00:00.000Z";
  }
  now() {
    this.clock += 250;
    return this.clock;
  }
}

function freshStore(): FileStore {
  const dir = mkdtempSync(path.join(tmpdir(), "mgm-evaluation-"));
  dirs.push(dir);
  return openStore(path.join(dir, "out"), { commit: COMMIT, seed: SITE_FIXTURE_SEED, agentRepeats: 5, cases: [...CASE_KEYS] });
}

const batch = (installation: Installation, store: FileStore, arms: ("deterministic" | "agent")[] = ["deterministic", "agent"]) =>
  runBatch({ installation, store, targets: targets(), expectations, arms, agentRepeats: 5, commit: COMMIT, seed: SITE_FIXTURE_SEED });

const packetOf = (store: FileStore) =>
  renderPacket({
    records: store.records(),
    expectations,
    cases: [...CASE_KEYS],
    leftOut: [],
    agentRepeats: 5,
    setupRefusals: store.setupRefusals(),
    changes: store.changes(),
  });

/** The faults of the failure run: a dropped connection after the run was reserved, a budget stop, and the run cap. */
const faults: Fault = ({ kind, key, attempt }) => {
  if (kind === "assist" && key === "C05" && attempt === 2) return "throw_after_reserve";
  if (kind === "assist" && key === "C07" && attempt === 3) return { status: 200, body: { status: "running", outcome: "stopped", stop_reason: "budget_tool_calls", refusal: null, run_recorded: true } };
  if (kind === "assist" && key === "C09" && attempt === 4) return { status: 409, body: { code: "agent_run_cap_reached", error: SENTINEL } };
  return undefined;
};

describe("the evaluation runner", () => {
  it("reproduces arm 2 on 24 of 24 cases, twice, and keeps each first result as the reference", async () => {
    const store = freshStore();
    const outcome = await batch(new DoubleInstallation(), store, ["deterministic"]);
    expect(outcome.stopped).toBeNull();
    const records = store.records().filter((r) => r.arm === "deterministic");
    expect(records).toHaveLength(48);
    const scores = records.filter((r) => r.repeat === 1).map((r) => score({ outcome: r.outcome, escalateTo: r.role, findings: r.findings.map((cat) => ({ cat })), hypotheses: r.hypotheses.map((code) => ({ code })) }, r.case, expectations));
    expect(scores.filter((s) => s.correct)).toHaveLength(24);
    for (const key of CASE_KEYS) expect(store.reference(key, 1)?.outcome).toBe(expectations[key].outcome);
  });

  it("carries on past a failing run, records it with its stop reason, logs a run cap refusal as no run, and finishes the refused runs on the next invocation", async () => {
    const store = freshStore();
    const installation = new DoubleInstallation(faults);
    const first = await batch(installation, store);
    expect(first.stopped).toBeNull();
    expect(first.capped).toEqual([{ organization: ORG_A, freesAt: "2026-11-26T00:00:00.000Z" }]);
    expect(first.remaining).toBeGreaterThan(0);

    const agent = () => store.records().filter((r) => r.arm === "agent");
    expect(agent().find((r) => r.case === "C05" && r.repeat === 2)).toMatchObject({ outcome: null, stopReason: "unexpected_answer", toolCalls: 2, model: "scripted-echo" });
    expect(agent().find((r) => r.case === "C07" && r.repeat === 3)).toMatchObject({ outcome: null, stopReason: "budget_tool_calls", toolCalls: 8 });
    expect(store.setupRefusals()).toEqual([{ arm: "agent", case: "C09", repeat: 4, code: "agent_run_cap_reached" }]);
    // After the cap, organization A waits; organization B's C14 does not.
    expect(agent().filter((r) => r.case === "C14")).toHaveLength(5);
    expect(agent().some((r) => r.case === "C10" && r.repeat === 4)).toBe(false);
    // Each investigation left running was cancelled: the stopped run, the dropped one, and the one the cap refused.
    expect(installation.cancelled.sort()).toEqual(["C05", "C07", "C09"]);
    expect(store.changes()).toEqual([
      { organization: ORG_A, plugin: "assistant", enabled: true },
      { organization: ORG_B, plugin: "assistant", enabled: true },
    ]);

    const second = await batch(new DoubleInstallation(), store);
    expect(second).toEqual({ stopped: null, capped: [], remaining: 0 });
    expect(agent()).toHaveLength(120);
    expect(store.records().filter((r) => r.arm === "deterministic")).toHaveLength(48);

    const packet = packetOf(store);
    if (WRITE) writeFileSync(GOLDEN, packet);
    expect(packet, "the packet differs from the golden file: run MGM_WRITE_EVALUATION_GOLDEN=1 npx vitest run --project lib src/lib/__tests__/evaluation-runner.test.ts and read the diff").toBe(
      readFileSync(GOLDEN, "utf8")
    );
  });

  it("stops before arm 3 while arm 2 lacks a result, differs between its runs, or is wrong", async () => {
    const refusedStore = freshStore();
    const refused = await batch(
      new DoubleInstallation(({ kind, key, attempt, assist }) =>
        kind === "start" && !assist && key === "C03" && attempt === 2 ? { status: 409, body: { code: "operation_running_limit" } } : undefined
      ),
      refusedStore
    );
    expect(refused.stopped).toEqual({ reason: "no_reference", cases: ["C03"] });
    expect(refusedStore.setupRefusals()).toEqual([{ arm: "deterministic", case: "C03", repeat: 2, code: "operation_running_limit" }]);
    expect(refusedStore.has("deterministic", "C03", 2)).toBe(false);
    // The next invocation runs the refused start, then arm 3.
    expect(await batch(new DoubleInstallation(), refusedStore)).toEqual({ stopped: null, capped: [], remaining: 0 });

    const store = freshStore();
    await batch(new DoubleInstallation(), store, ["deterministic"]);
    const reference = store.reference("C17", 2)!;
    store.setReference("C17", 2, { ...reference, hypotheses: [] , outcome: "evidence_limited", escalateTo: null });
    expect((await batch(new DoubleInstallation(), store)).stopped).toEqual({ reason: "deterministic_differs", cases: ["C17"] });
    expect(store.records().some((r) => r.arm === "agent")).toBe(false);
  });

  it("publishes no token, investigation or evidence id, device id or name, tenant data, or text a route answered with", async () => {
    const store = freshStore();
    const installation = new DoubleInstallation(faults);
    await batch(installation, store);
    await batch(new DoubleInstallation(), store);
    store.writePacket(packetOf(store));

    const published = ["evaluation.json", "log.jsonl", "packet.md", ...readdirSync(path.join(store.dir, "records")).map((f) => `records/${f}`)];
    const text = published.map((f) => readFileSync(path.join(store.dir, f), "utf8")).join("\n");
    for (const id of installation.ids) expect(text, id).not.toContain(id);
    for (const forbidden of [SENTINEL, "Unit 1", "+000000000000", "Battery", "Grid meter", "Inverter", "Solar meter", "@example.org", "eyJ", "Bearer", "sb-", "service_role", "#/items"]) {
      expect(text, forbidden).not.toContain(forbidden);
    }
    // A device's id is its microgrid's number and its own; a microgrid's has 00 there.
    expect(text).not.toMatch(/0000000c(?!00)[0-9a-f]{4}/);
    // The references keep evidence pointers, so they stay in private/.
    expect(readdirSync(path.join(store.dir, "private")).length).toBe(48);
  });

  it("has a record value for every stop the assisted step can answer", () => {
    for (const reason of [...HARNESS_STOP_REASONS, "proposal_refused"]) expect(STOP_REASONS, reason).toContain(reason);
  });

  it("reads the fixture seed from its source and the cases from --cases", () => {
    expect(fixtureSeed(readFileSync(path.join(REPO_ROOT, "src/lib/metering/fixture/site-samples.ts"), "utf8"))).toBe(SITE_FIXTURE_SEED);
    expect(caseList(undefined)).toEqual([...CASE_KEYS]);
    expect(caseList("c17,C01")).toEqual(["C01", "C17"]);
    expect(() => caseList("C25")).toThrow("C25");
  });

  it("starts under plain Node, as npm run evaluation runs it, and refuses to run without --disposable", () => {
    const node = (...args: string[]) =>
      spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/evaluation/resolve-hooks.mjs", "scripts/evaluation/run.ts", ...args], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 60_000,
      });
    const help = node("--help");
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain("npm run evaluation -- run --disposable --out DIR");
    const form = node("form");
    expect(form.status, form.stderr).toBe(0);
    expect(readAnswerForm(form.stdout, { commit: COMMIT, seed: SITE_FIXTURE_SEED })).toEqual({ records: [], unanswered: [...CASE_KEYS], problems: [] });
    const dir = mkdtempSync(path.join(tmpdir(), "mgm-evaluation-"));
    dirs.push(dir);
    const refused = node("run", "--out", path.join(dir, "out"));
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("run needs --disposable");
    expect(existsSync(path.join(dir, "out"))).toBe(false);
  });
});
