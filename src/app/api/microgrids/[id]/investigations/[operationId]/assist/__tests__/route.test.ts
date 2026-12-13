/**
 * POST /api/microgrids/[id]/investigations/[operationId]/assist (#133 A3-8),
 * with the session, the composer, the step and the host's reader replaced. The
 * route's own work is what is tested: the ids and body checked first, the
 * session asked before anything is read, an agent client refused, the
 * microgrid's organization read through the caller's client, the writing
 * composer composed for it, the step given this request's own reader and the
 * path's ids, each answer mapped, and the composition disposed in every
 * outcome. The step is assisted-step.test.ts's and the real route against a
 * database, with the real reader, is assist.db.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";

const mocks = vi.hoisted(() => ({
  compose: vi.fn(),
  dispose: vi.fn(async () => {}),
  step: vi.fn(),
  getUser: vi.fn(),
  from: vi.fn(),
  access: vi.fn(),
  readPort: vi.fn(),
  clients: [] as object[],
}));

vi.mock("@/lib/operations/compose", () => ({
  composeOperations: (...args: unknown[]) => mocks.compose(...args),
}));
vi.mock("@/lib/operations/assisted-compose", () => ({
  assistedStep: (...args: unknown[]) => mocks.step(...args),
}));
vi.mock("@/lib/auth/access", () => ({
  getCurrentUserAccess: (...args: unknown[]) => mocks.access(...args),
}));
vi.mock("@/lib/gui/host/server/harness-read", () => ({
  hostReadPort: (...args: unknown[]) => mocks.readPort(...args),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const client = { from: mocks.from, auth: { getUser: mocks.getUser } };
    mocks.clients.push(client);
    return client;
  },
}));

import { recordCaller } from "@/lib/runtime/caller";
import { investigationProjection } from "@/lib/operations/assisted-projection";
import { assistStepDigest, checkAssistConfirmation } from "@/lib/operations/surface/assist-notice";
import { POST, maxDuration } from "../route";

const MG = "660e8400-e29b-41d4-a716-446655440000";
const ORG = "660e8400-e29b-41d4-a716-446655440099";
const OP = "660e8400-e29b-41d4-a716-446655440010";
const USER = { id: "660e8400-e29b-41d4-a716-4466554400aa" };
const READER = { read: vi.fn() };

const request = (body: unknown = {}) =>
  new NextRequest(`http://localhost/api/microgrids/${MG}/investigations/${OP}/assist`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "accept-language": "en-GB" },
    body: JSON.stringify(body),
  });
const send = (id = MG, operationId = OP, body?: unknown) => POST(request(body), { params: Promise.resolve({ id, operationId }) });

const investigation = (over: Record<string, unknown> = {}) => ({
  id: OP,
  microgridId: MG,
  organizationId: ORG,
  status: "running",
  failureCode: null,
  ...over,
});
const run = { usage: { modelCalls: 3, toolCalls: 2, tokens: 0, cost: 0 }, trace: [], recorded: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.clients.length = 0;
  mocks.getUser.mockResolvedValue({ data: { user: USER } });
  mocks.from.mockImplementation(() => ({
    select: () => ({
      eq: () => ({ maybeSingle: async () => ({ data: { id: MG, communities: { org_id: ORG } }, error: null }) }),
    }),
  }));
  mocks.compose.mockResolvedValue({ ok: true, data: { operations: { id: "capability" }, dispose: mocks.dispose } });
  mocks.access.mockResolvedValue({ user: USER, roles: [{ role: "org_manager", scope_type: "org", scope_id: ORG }] });
  mocks.readPort.mockReturnValue(READER);
  mocks.step.mockResolvedValue({ ok: true, data: { outcome: "completed", investigation: investigation({ status: "completed" }), run } });
});

describe("POST assist, before any write", () => {
  it("answers 400 for ids that are not UUIDs and a body of another shape, reading nothing", async () => {
    expect(await (await send("nope")).json()).toMatchObject({ code: "operations_invalid_microgrid_id" });
    expect(await (await send(MG, "nope")).json()).toMatchObject({ code: "operations_invalid_operation_id" });
    const bad = await send(MG, OP, { date: "2026-09-04" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "invalid_body" });
    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("answers 401 with no session, before the microgrid is read", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    const res = await send();
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "operations_unauthenticated" });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.compose).not.toHaveBeenCalled();
    expect(mocks.step).not.toHaveBeenCalled();
  });

  it("refuses an agent client with 403, before the microgrid is read or anything composed", async () => {
    mocks.getUser.mockImplementation(async () => {
      // The client the route made, recorded as createClient records one built on an agent's bearer token.
      recordCaller(mocks.clients.at(-1)!, { kind: "agent", clientId: "660e8400-e29b-41d4-a716-4466554400cc" });
      return { data: { user: USER } };
    });
    const res = await send();
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "operations_agent_refused" });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.compose).not.toHaveBeenCalled();
    expect(mocks.step).not.toHaveBeenCalled();
    expect(mocks.readPort).not.toHaveBeenCalled();
  });

  it("answers 404 for a microgrid the caller's client cannot see, and 503 when it cannot be read", async () => {
    const answer = (data: unknown, error: unknown) =>
      mocks.from.mockImplementation(() => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data, error }) }) }) }));
    answer(null, null);
    expect((await send()).status).toBe(404);
    answer(null, { message: "RAW" });
    const res = await send();
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain("RAW");
    expect(mocks.compose).not.toHaveBeenCalled();
  });

  it("composes the writing composer for the microgrid's organization, and answers its refusal as { error, code }", async () => {
    // Another organization's manager, a tenant-only account and an operations plugin that is off are all its refusals.
    for (const [status, code] of [[403, "operations_forbidden"], [409, "operations_disabled"], [503, "operations_gate_unavailable"]] as const) {
      mocks.compose.mockResolvedValue({ ok: false, status, code, message: `${code} message` });
      const res = await send();
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error: `${code} message`, code });
    }
    expect(mocks.compose).toHaveBeenCalledWith({ supabase: expect.anything(), organizationId: ORG });
    expect(mocks.dispose).not.toHaveBeenCalled();
    expect(mocks.step).not.toHaveBeenCalled();
    expect(mocks.readPort).not.toHaveBeenCalled();
  });
});

describe("POST assist", () => {
  it("runs the step for the path's ids with this request's reader, and disposes", async () => {
    const res = await send();
    expect(res.status).toBe(200);
    expect(mocks.step).toHaveBeenCalledTimes(1);
    expect(mocks.step).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG,
        operationId: OP,
        microgridId: MG,
        operations: { id: "capability" },
        reads: READER,
        signal: expect.any(AbortSignal),
      })
    );
    // The reader is made for the organization the microgrid's belongs to, with the investigation's own projection,
    // over a context for this session and nothing a model or a body chose.
    const [ctx, org, options] = mocks.readPort.mock.calls[0];
    expect(org).toBe(ORG);
    expect(options).toEqual({ project: investigationProjection });
    expect(ctx.access.user).toBe(USER);
    expect(ctx.caller).toEqual({ kind: "browser" });
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("builds the reader's context from a session check of its own, and refuses a person with no role", async () => {
    mocks.access.mockResolvedValue({ user: USER, roles: [] });
    const res = await send();
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "operations_forbidden" });
    expect(mocks.step).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("answers a stored result as finished, saying an assisted run is recorded and the form and citations checked", async () => {
    const body = await (await send()).json();
    expect(body).toEqual({
      investigation_id: OP,
      status: "completed",
      failure_code: null,
      outcome: "completed",
      message: expect.stringContaining("An assisted run is recorded"),
      run_recorded: true,
      href: `/microgrids/${MG}/investigations/${OP}`,
    });
    expect(body.message).toContain("form and citations were checked");
    for (const forbidden of [/checked by the database/i, /produced by the assistant/i, /verified/i]) expect(body.message).not.toMatch(forbidden);
  });

  it("answers a stop with 200, its reason in words, and the investigation still running", async () => {
    mocks.step.mockResolvedValue({
      ok: true,
      data: { outcome: "stopped", reason: "budget_model_calls", refusal: null, investigation: investigation(), run: { ...run, recorded: false } },
    });
    const res = await send();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      investigation_id: OP,
      status: "running",
      failure_code: null,
      outcome: "stopped",
      stop_reason: "budget_model_calls",
      refusal: null,
      message: expect.stringMatching(/limit of model calls.*still running.*continue it to store the standard result, or cancel it/),
      run_recorded: false,
      href: `/microgrids/${MG}/investigations/${OP}`,
    });
  });

  it("says a stop on an investigation that ended meanwhile ended it, and carries the database's refusal code", async () => {
    mocks.step.mockResolvedValue({
      ok: true,
      data: { outcome: "stopped", reason: "gate_denied", refusal: null, investigation: investigation({ status: "cancelled" }), run },
    });
    expect((await (await send()).json()).message).toContain("was ended while the assistant worked");
    mocks.step.mockResolvedValue({
      ok: true,
      data: { outcome: "stopped", reason: "proposal_refused", refusal: "result_citation_invalid", investigation: investigation(), run },
    });
    expect(await (await send()).json()).toMatchObject({ stop_reason: "proposal_refused", refusal: "result_citation_invalid" });
  });

  it("answers a capture that ended the investigation, or found the day not over, as a start does", async () => {
    mocks.step.mockResolvedValue({ ok: true, data: { outcome: "waiting", investigation: investigation() } });
    expect(await (await send()).json()).toMatchObject({ outcome: "waiting", status: "running", message: expect.stringContaining("only just ended") });
    mocks.step.mockResolvedValue({
      ok: true,
      data: { outcome: "failed", investigation: investigation({ status: "failed", failureCode: "access_refused" }) },
    });
    expect(await (await send()).json()).toMatchObject({ outcome: "failed", failure_code: "access_refused" });
  });

  it("answers a refusal as { error, code }, naming the investigation only when it is still running", async () => {
    mocks.step.mockResolvedValue({
      ok: false,
      failure: { ok: false, status: 409, code: "agent_run_exists", message: "The assistant has already had its one run." },
      investigationId: OP,
    });
    const named = await send();
    expect(named.status).toBe(409);
    expect(await named.json()).toEqual({
      error: expect.stringContaining("The assistant has already had its one run. The investigation is still running"),
      code: "agent_run_exists",
      investigation_id: OP,
      href: `/microgrids/${MG}/investigations/${OP}`,
    });

    for (const [status, code] of [
      [409, "assistant_disabled"],
      [409, "operation_not_running"],
      [404, "operations_not_found"],
      [403, "operations_forbidden"],
    ] as const) {
      mocks.step.mockResolvedValue({ ok: false, failure: { ok: false, status, code, message: `${code} message` }, investigationId: null });
      const res = await send();
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error: `${code} message`, code });
    }
  });

  it("disposes the composition in every outcome, a step that throws included", async () => {
    mocks.step.mockRejectedValue(new Error("boom"));
    await expect(send()).rejects.toThrow("boom");
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });
});

describe("POST assist, a request that was not made from the step (#411)", () => {
  const NONE = { provider: null, destination: "none" } as const;
  const DIGEST = assistStepDigest({ run: NONE, organizationId: ORG, operationId: OP });

  /** The step as `assistedStep` checks it: the request's own confirmation against the step for this organization and investigation. */
  const checking = () =>
    mocks.step.mockImplementation(async (options: { organizationId: string; operationId: string; confirmation?: { digest?: string } }) => {
      const refused = checkAssistConfirmation({ run: NONE, organizationId: options.organizationId, operationId: options.operationId }, options.confirmation);
      return refused
        ? { ok: false, failure: refused, investigationId: null }
        : { ok: true, data: { outcome: "completed", investigation: investigation({ status: "completed" }), run } };
    });
  const raw = (body: string | null) =>
    POST(
      new NextRequest(`http://localhost/api/microgrids/${MG}/investigations/${OP}/assist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        ...(body === null ? {} : { body }),
      }),
      { params: Promise.resolve({ id: MG, operationId: OP }) }
    );

  it("hands the body's confirmation to the step, and nothing else of the body", async () => {
    const confirmation = { digest: DIGEST, acknowledged: [] };
    await send(MG, OP, { confirmation });
    expect(mocks.step).toHaveBeenCalledWith(expect.objectContaining({ confirmation }));
  });

  it("refuses with 428 a POST with no confirmation, a body of {} and an empty body, naming no investigation and starting nothing", async () => {
    checking();
    for (const body of [null, "", "{}"]) {
      const res = await raw(body);
      expect(res.status, String(body)).toBe(428);
      expect(await res.json()).toEqual({
        error: expect.stringContaining("starts only from its confirmation step"),
        code: "operations_assist_confirmation_required",
        field: "confirmation",
      });
    }
    // The step was asked each time, with no confirmation: the refusal is the step's, before anything is read or sent.
    for (const [options] of mocks.step.mock.calls) expect(options.confirmation).toBeUndefined();
  });

  it("refuses with 409 a confirmation for another step, and takes the one the step shows", async () => {
    checking();
    const stale = await send(MG, OP, { confirmation: { digest: "0".repeat(64), acknowledged: [] } });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "operations_assist_step_changed", field: "confirmation" });
    const current = await send(MG, OP, { confirmation: { digest: DIGEST, acknowledged: [] } });
    expect(current.status).toBe(200);
  });

  it("answers 400 for a confirmation of another shape, before anything is read", async () => {
    for (const confirmation of [{ digest: "" , acknowledged: [] }, { digest: DIGEST }, { digest: DIGEST, acknowledged: [], extra: 1 }, "x"]) {
      const res = await send(MG, OP, { confirmation });
      expect(res.status, JSON.stringify(confirmation)).toBe(400);
    }
    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.step).not.toHaveBeenCalled();
  });
});

describe("maxDuration", () => {
  it("is set on this route, at the host's 300 seconds the run record's stale margin is built on", () => {
    expect(maxDuration).toBe(300);
  });

  it("is checked against the installation's function limit before a release, as docs/releasing.md says", () => {
    const releasing = readFileSync(path.resolve(__dirname, "../../../../../../../../../docs/releasing.md"), "utf8");
    expect(releasing).toMatch(/assist route/);
    expect(releasing).toMatch(/maxDuration/);
    expect(releasing).toMatch(/Fluid compute/);
  });

  it("is set on none of the plugin's other routes: a start, a continue and a cancel are short and keep the platform's default", () => {
    const root = path.resolve(__dirname, "../../../../../../../..", "app/api/microgrids/[id]/investigations");
    const routes = (dir: string): string[] =>
      readdirSync(dir).flatMap((entry) => {
        const full = path.join(dir, entry);
        if (entry === "__tests__") return [];
        return statSync(full).isDirectory() ? routes(full) : entry === "route.ts" ? [full] : [];
      });
    const exporting = routes(root).filter((file) => /export\s+const\s+maxDuration\b/.test(readFileSync(file, "utf8")));
    expect(exporting.map((file) => path.relative(root, file))).toEqual([path.join("[operationId]", "assist", "route.ts")]);
    // And the four routes are all there to be checked.
    expect(routes(root).map((file) => path.relative(root, file)).sort()).toEqual(
      ["[operationId]/assist/route.ts", "[operationId]/cancel/route.ts", "[operationId]/continue/route.ts", "route.ts"].map((p) => path.join(...p.split("/"))).sort()
    );
  });
});
