/**
 * assistantGate (ADR-007 decision 5): it asks the assistant plugin's gate
 * for the organization as a write, and refuses with the gate's own answer
 * while the plugin is off. For an agent client signed in as a tenant (RFC
 * #259 § 5), unitAssistantGate and tenantAgentGate ask about the unit's
 * organization, the one fn_tenant_home named, never one the request names.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const checkGate = vi.fn();
vi.mock("@/lib/runtime/gate", () => ({ checkGate: (...args: unknown[]) => checkGate(...args) }));

import { assistantGate, tenantAgentGate, unitAssistantGate } from "../agent";
import { AGENT_CALLER, ORG_A, ORG_B, contextFor, managerOf, tenantOf } from "./host-fakes";

const OFF = { ok: false, status: 409, code: "assistant_disabled", message: "The assistant is disabled for this organization." };

// A block body: a function the hook returned would be run as its cleanup.
beforeEach(() => {
  checkGate.mockReset();
});

describe("assistantGate", () => {
  it("asks the assistant plugin's gate for the organization, as a write", async () => {
    checkGate.mockResolvedValue({ ok: true, organizationId: ORG_A });
    expect(await assistantGate(contextFor([managerOf(ORG_A)], undefined, AGENT_CALLER), ORG_A)).toBeNull();
    expect(checkGate).toHaveBeenCalledWith(expect.anything(), {
      plugin: "assistant",
      target: { kind: "organization", id: ORG_A },
      method: "GET",
      access: "write",
    });
  });

  it("refuses with the gate's answer while the plugin is off", async () => {
    checkGate.mockResolvedValue(OFF);
    expect(await assistantGate(contextFor([managerOf(ORG_A)], undefined, AGENT_CALLER), ORG_A)).toEqual(OFF);
  });

  it("throws for an organization the caller cannot reach, as pluginGate does", async () => {
    await expect(assistantGate(contextFor([managerOf(ORG_A)], undefined, AGENT_CALLER), ORG_B)).rejects.toThrow();
    expect(checkGate).not.toHaveBeenCalled();
  });
});

describe("the gates for a tenant's own unit", () => {
  const UNIT = "e7100000-0000-4000-8009-000000000001";
  const STRANGER = "e7100000-0000-4000-8009-000000000002";
  const TENANT_OFF = { ok: false, status: 409, code: "tenant_app_disabled", message: "The tenant app is disabled for this organization." };
  /** The unit as readTenantUnits gives it, with its organization from fn_tenant_home. */
  const unit = { tenantId: UNIT, organizationId: ORG_B };
  const tenantAgent = () => contextFor([tenantOf(UNIT)], undefined, AGENT_CALLER);
  const decisions = (byPlugin: Record<string, unknown>) =>
    void checkGate.mockImplementation(async (_s: unknown, r: { plugin: string }) => byPlugin[r.plugin] ?? { ok: true, organizationId: ORG_B });
  const asked = () => checkGate.mock.calls.map(([, r]) => `${(r as { target: { id: string } }).target.id} ${(r as { plugin: string }).plugin}`);

  it("asks the assistant's gate about the unit's organization, and lets the read through while it is on", async () => {
    decisions({});
    expect(await unitAssistantGate(tenantAgent(), unit)).toBeNull();
    expect(checkGate).toHaveBeenCalledWith(expect.anything(), {
      plugin: "assistant",
      target: { kind: "organization", id: ORG_B },
      method: "GET",
      access: "write",
    });
  });

  it("refuses a tenant agent client while the assistant is off for the unit's organization", async () => {
    decisions({ assistant: OFF });
    expect(await unitAssistantGate(tenantAgent(), unit)).toEqual(OFF);
  });

  it("throws for a unit the caller holds no tenant row for, asking nothing", async () => {
    await expect(unitAssistantGate(tenantAgent(), { tenantId: STRANGER, organizationId: ORG_B })).rejects.toThrow();
    await expect(tenantAgentGate(contextFor([managerOf(ORG_B)], undefined, AGENT_CALLER), unit)).rejects.toThrow();
    expect(checkGate).not.toHaveBeenCalled();
  });

  it("asks the assistant first and then the tenant app, and lets the read through only while both are on", async () => {
    decisions({});
    expect(await tenantAgentGate(tenantAgent(), unit)).toBeNull();
    expect(asked()).toEqual([`${ORG_B} assistant`, `${ORG_B} tenant-app`]);
  });

  it.each([
    ["the assistant", { assistant: OFF }, OFF, [`${ORG_B} assistant`]],
    ["the tenant app", { "tenant-app": TENANT_OFF }, TENANT_OFF, [`${ORG_B} assistant`, `${ORG_B} tenant-app`]],
  ])("refuses while %s is off, with its gate's answer", async (_name, byPlugin, refusal, calls) => {
    decisions(byPlugin);
    expect(await tenantAgentGate(tenantAgent(), unit)).toEqual(refusal);
    expect(asked()).toEqual(calls);
  });
});
