/**
 * The gate an assisted step asks before every model call (#133 A3-7, ADR-009
 * decision 6): each leg of it, alone, with its sources mocked. The database
 * test (assisted-step.db.test.ts) cannot tell the person's-access leg from the
 * step's own re-read of the investigation, so each leg is pinned here.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ASSISTANT_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { OPERATIONS_PLUGIN_NAME } from "../compose";

const authorizeOrganization = vi.fn();
const checkGate = vi.fn();

vi.mock("@/lib/runtime/scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/scope")>()),
  authorizeOrganization: (...args: unknown[]) => authorizeOrganization(...args),
}));
vi.mock("@/lib/runtime/gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/gate")>()),
  checkGate: (...args: unknown[]) => checkGate(...args),
}));

import { assistantStepGate } from "../assist-gate";

const ORG = "00000000-0000-4000-8000-0000000000a0";
const supabase = {} as SupabaseClient;
const ON = { ok: true, organizationId: ORG };
const OFF = { ok: false, status: 409, code: "off", message: "off" };
const signal = new AbortController().signal;

/** Plugin state by name, so a leg can be turned off alone. */
function plugins(state: Partial<Record<string, unknown>>) {
  checkGate.mockImplementation(async (_client: unknown, request: { plugin: string }) => {
    const answer = state[request.plugin];
    if (answer instanceof Error) throw answer;
    return answer ?? ON;
  });
}

beforeEach(() => {
  authorizeOrganization.mockReset().mockResolvedValue({ ok: true });
  checkGate.mockReset();
  plugins({});
});

describe("assistantStepGate", () => {
  it("allows when the person has access and both plugins are on, asking each as a write for the organization", async () => {
    expect(await assistantStepGate(supabase, ORG)(1, signal)).toBe("allow");
    expect(authorizeOrganization).toHaveBeenCalledWith(supabase, ORG);
    const asked = checkGate.mock.calls.map(([, request]) => request);
    expect(asked.map((r) => r.plugin).sort()).toEqual([ASSISTANT_PLUGIN_NAME, OPERATIONS_PLUGIN_NAME].sort());
    // `access` alone decides: `method` is "GET" and says nothing about it, as runtime/__tests__/gate.test.ts pins
    // ("honours an explicit access override"). The request is exactly this, so a change that leaves `access` out, or
    // that reads the check as the method's, fails here instead of silently asking the gate as a read.
    for (const request of asked) {
      expect(request).toEqual({ plugin: expect.any(String), target: { kind: "organization", id: ORG }, method: "GET", access: "write" });
    }
  });

  it("denies when the person's access is gone, whatever the plugins say", async () => {
    authorizeOrganization.mockResolvedValue({ ok: false, reason: "forbidden" });
    expect(await assistantStepGate(supabase, ORG)(1, signal)).toBe("deny");
  });

  it("denies when the assistant plugin is off, and when the operations plugin is off", async () => {
    plugins({ [ASSISTANT_PLUGIN_NAME]: OFF });
    expect(await assistantStepGate(supabase, ORG)(1, signal)).toBe("deny");
    plugins({ [OPERATIONS_PLUGIN_NAME]: OFF });
    expect(await assistantStepGate(supabase, ORG)(1, signal)).toBe("deny");
  });

  it("asks every time it is called and keeps no answer", async () => {
    const gate = assistantStepGate(supabase, ORG);
    expect(await gate(1, signal)).toBe("allow");
    authorizeOrganization.mockResolvedValue({ ok: false, reason: "forbidden" });
    expect(await gate(2, signal)).toBe("deny");
    expect(authorizeOrganization).toHaveBeenCalledTimes(2);
  });

  it("lets a source that throws reject, which the step and the runner read as no", async () => {
    authorizeOrganization.mockRejectedValue(new Error("auth down"));
    await expect(assistantStepGate(supabase, ORG)(1, signal)).rejects.toThrow("auth down");
    authorizeOrganization.mockResolvedValue({ ok: true });
    plugins({ [ASSISTANT_PLUGIN_NAME]: new Error("gate down") });
    await expect(assistantStepGate(supabase, ORG)(1, signal)).rejects.toThrow("gate down");
  });
});
