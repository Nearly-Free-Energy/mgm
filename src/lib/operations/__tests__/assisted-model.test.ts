/**
 * Which harness an assisted run uses (#133 A3-12): the provider's while the
 * model provider registry holds one, the scripted double while it does not, and
 * the registry holds one only while the installation's key and model are set.
 * No call is made here.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { echoModel } from "@/lib/assistant/harness/scripted";
import type { ModelPort } from "@/lib/assistant/harness/ports";
import { ModelProviderRegistry } from "@/lib/assistant/model/providers";
import { getMgmRuntime, resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { assistedRunFrom, currentAssistedRun } from "../assisted-model";
import { PROVIDER_BUDGETS, REGISTERED_BUDGETS, REGISTERED_RUN_IDENTITY, registeredHarness } from "../assisted-wiring";

vi.mock("@/lib/metering/openems-provider", () => ({
  createOpenEmsMeteringProvider: (supabase: unknown) => ({ kind: "openems", supabase }),
}));

afterEach(async () => {
  vi.unstubAllEnvs();
  await resetMgmRuntimeForTests();
});

const IDENTITY = { harnessId: "messages-loop", harnessVersion: "1.p2", modelConfigId: "claude-sonnet-5-5:c1" };
const port: ModelPort = echoModel({ calls: [], from: "none" });
const registryWith = (host: string | null = "api.example.invalid") => {
  const registry = new ModelProviderRegistry();
  const create = vi.fn(() => port);
  registry.register({ name: "alpha", host, model: "claude-sonnet-5-5", identity: IDENTITY, create });
  return { registry, create };
};

describe("the run an installation makes", () => {
  it("is the scripted double while no provider is registered: it names no provider, sends nothing, and runs as it did", () => {
    const run = assistedRunFrom(new ModelProviderRegistry());
    expect(run.provider).toBeNull();
    expect(run.destination).toBe("none");
    expect(run.harness).toBe(registeredHarness);
    expect(run.identity).toEqual(REGISTERED_RUN_IDENTITY);
    expect(run.budgets).toBe(REGISTERED_BUDGETS);
  });

  it("is the provider's once one is registered, with its model, its run identity and the provider's limits", () => {
    const { registry } = registryWith();
    const run = assistedRunFrom(registry);
    expect(run.provider).toEqual({ name: "alpha", host: "api.example.invalid", model: "claude-sonnet-5-5" });
    expect(run.destination).toBe("provider");
    expect(run.identity).toEqual(IDENTITY);
    expect(run.budgets).toBe(PROVIDER_BUDGETS);
    expect(run.harness).not.toBe(registeredHarness);
  });

  it("makes the provider's port when the harness is built, with the configured model, once per build, so two runs share no conversation", () => {
    const { registry, create } = registryWith();
    const run = assistedRunFrom(registry);
    expect(create).not.toHaveBeenCalled();
    const reads = { read: vi.fn() };
    run.harness({ operations: {} as never, reads });
    run.harness({ operations: {} as never, reads });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledWith({ model: "claude-sonnet-5-5" });
  });

  it("says nothing is sent when the provider calls no one", () => {
    expect(assistedRunFrom(registryWith(null).registry).destination).toBe("none");
  });

  it("does not choose between two providers", () => {
    const { registry } = registryWith();
    registry.register({ name: "beta", host: null, model: "model-1", identity: IDENTITY, create: () => port });
    expect(() => assistedRunFrom(registry)).toThrowError(expect.objectContaining({ code: "ambiguous_provider" }));
  });

  it("returns an identity it owns, so a change to it changes nothing the registry holds", () => {
    const { registry } = registryWith();
    const run = assistedRunFrom(registry);
    (run.identity as { modelConfigId: string }).modelConfigId = "changed:c9";
    expect(assistedRunFrom(registry).identity).toEqual(IDENTITY);
  });
});

describe("the run the installation's own registry gives", () => {
  it("is the scripted double with no key, whatever else is set", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", "");
    vi.stubEnv("MGM_ANTHROPIC_MODEL", "claude-opus-5-5");
    const run = await currentAssistedRun();
    expect(run.provider).toBeNull();
    expect(run.destination).toBe("none");
    expect(run.harness).toBe(registeredHarness);
    expect((await getMgmRuntime()).modelProviders.names()).toEqual([]);
  });

  it("is the provider's with a key, the default model and the identity its record names", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", "sk-synthetic-assisted-model-0123456789");
    vi.stubEnv("MGM_ANTHROPIC_MODEL", "");
    const run = await currentAssistedRun();
    expect(run.provider).toEqual({ name: "anthropic", host: "api.anthropic.com", model: "claude-sonnet-5-5" });
    expect(run.destination).toBe("provider");
    expect(run.identity).toEqual({ harnessId: "messages-loop", harnessVersion: "1.p2", modelConfigId: "claude-sonnet-5-5:c1" });
  });

  it("is the double again when the model name cannot be one, rather than another model than the one named", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", "sk-synthetic-assisted-model-0123456789");
    vi.stubEnv("MGM_ANTHROPIC_MODEL", "not a model");
    expect((await currentAssistedRun()).provider).toBeNull();
  });
});

describe("the provider's limits", () => {
  it("keep ADR-009 decision 6's counts and wall clock, and bound tokens and cost, which the double leaves unbounded", () => {
    expect(PROVIDER_BUDGETS).toMatchObject({ modelCalls: 12, toolCalls: 8, wallClockMs: 120_000 });
    expect(PROVIDER_BUDGETS.tokens).toBeLessThan(Number.MAX_SAFE_INTEGER);
    expect(PROVIDER_BUDGETS.cost).toBeLessThan(Number.MAX_SAFE_INTEGER);
    expect(PROVIDER_BUDGETS.tokens).toBeGreaterThan(0);
    expect(PROVIDER_BUDGETS.cost).toBeGreaterThan(0);
    expect(Object.isFrozen(PROVIDER_BUDGETS)).toBe(true);
    expect(REGISTERED_BUDGETS.tokens).toBe(Number.MAX_SAFE_INTEGER);
  });
});
