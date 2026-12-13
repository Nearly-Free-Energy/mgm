/**
 * Gating (docs/build/tutorial.md, step 5): what the gate answers for a
 * plugin that is off, through MGM's own gate helpers. Plugin state is the
 * one read that is stood in for (./fakes.ts answers
 * `mgm_plugin_enabled_for_org`), as in src/lib/runtime/__tests__/gate.test.ts.
 */
import { afterEach, describe, expect, it } from "vitest";
import { MGM_BUNDLED_PLUGINS, getBundledPlugin } from "@/lib/plugins/bundled";
import { MgmGate, checkGate, gateRoute } from "@/lib/runtime/gate";
import { getMgmRuntime, resetMgmRuntimeForTests } from "@/lib/runtime/root";
import type { MgmCatalog } from "@/lib/runtime/services";
import { FLAT_RATE_PLUGIN, FLAT_RATE_PLUGIN_NAME } from "../flat-rate/catalog-entry";
import { composeUsageEstimate } from "./compose-usage-estimate";
import { MICROGRID_A, ORG_A, ORG_B, fakeClient, type FakePerson } from "./fakes";

const person = (pluginState: FakePerson["pluginState"]) =>
  fakeClient({ userId: "user-a", organizationId: ORG_A, microgrids: [MICROGRID_A], pluginState });

const organization = { kind: "organization", id: ORG_A } as const;

afterEach(async () => {
  await resetMgmRuntimeForTests();
});

describe("gating: the runtime's gate, for the bundled plugin the example's capability reads", () => {
  it("refuses a write with 409 metering_disabled while the plugin is off", async () => {
    const supabase = person(false);
    await expect(checkGate(supabase, { plugin: "metering", target: organization, method: "POST" })).resolves.toEqual({
      ok: false,
      status: 409,
      code: "metering_disabled",
      message:
        "Metering is disabled for this organization. Enable it in Settings → Plugins; configuration, assignments, and readings are preserved.",
    });
    expect(supabase.rpc).toHaveBeenCalledWith("mgm_plugin_enabled_for_org", {
      _org_id: ORG_A,
      _plugin_name: "metering",
    });
  });

  it("hands a route the response to send: gateRoute answers 409 with the code, or null to continue", async () => {
    const blocked = await gateRoute(person(false), { plugin: "metering", target: organization, method: "PATCH" });
    expect(blocked?.status).toBe(409);
    await expect(blocked?.json()).resolves.toMatchObject({ code: "metering_disabled" });

    await expect(
      gateRoute(person(true), { plugin: "metering", target: organization, method: "PATCH" })
    ).resolves.toBeNull();
  });

  it("lets a read through while the plugin is off, without asking for its state", async () => {
    const supabase = person(false);
    await expect(checkGate(supabase, { plugin: "metering", target: organization, method: "GET" })).resolves.toEqual({
      ok: true,
      organizationId: null,
    });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("fails closed with 503 metering_gate_unavailable when the plugin's state cannot be read", async () => {
    await expect(
      checkGate(person("unreadable"), { plugin: "metering", target: organization, method: "POST" })
    ).resolves.toMatchObject({ ok: false, status: 503, code: "metering_gate_unavailable" });
  });

  it("does not know a plugin the catalog does not list", async () => {
    await expect(
      checkGate(person(true), { plugin: FLAT_RATE_PLUGIN_NAME, target: organization, method: "POST" })
    ).rejects.toThrow('Unknown MGM plugin "example-flat-rate"');
  });
});

describe("gating: a gate whose catalog lists the example's own entry", () => {
  const catalog: MgmCatalog = {
    plugins: [...MGM_BUNDLED_PLUGINS, FLAT_RATE_PLUGIN],
    get: (name) => (name === FLAT_RATE_PLUGIN.name ? FLAT_RATE_PLUGIN : getBundledPlugin(name)),
    isCore: (name) => (name === FLAT_RATE_PLUGIN.name ? FLAT_RATE_PLUGIN.core : getBundledPlugin(name)?.core ?? false),
  };
  const gate = new MgmGate(catalog);

  it("names the refusal after the plugin, hyphens as underscores, with the catalog's display name", async () => {
    await expect(
      gate.check(person(false), { plugin: FLAT_RATE_PLUGIN_NAME, target: organization, method: "POST" })
    ).resolves.toEqual({
      ok: false,
      status: 409,
      code: "example_flat_rate_disabled",
      message: "Flat-rate example is disabled for this organization. Enable it in Settings → Plugins.",
    });
    await expect(
      gate.check(person("unreadable"), { plugin: FLAT_RATE_PLUGIN_NAME, target: organization, method: "POST" })
    ).resolves.toMatchObject({ ok: false, status: 503, code: "example_flat_rate_gate_unavailable" });
  });

  it("passes a write with the organization it resolved while the plugin is on", async () => {
    await expect(
      gate.check(person(true), { plugin: FLAT_RATE_PLUGIN_NAME, target: organization, method: "POST" })
    ).resolves.toEqual({ ok: true, organizationId: ORG_A });
  });
});

describe("gating: the example's composer", () => {
  it("refuses with the gate's own answer while the plugin is off, and opens no scope", async () => {
    const runtime = await getMgmRuntime();
    const before = runtime.root.registry.size;
    const supabase = person(false);
    const composed = await composeUsageEstimate({ supabase, organizationId: ORG_A });
    expect(composed).toEqual(
      await checkGate(supabase, { plugin: "metering", target: organization, method: "GET", access: "write" })
    );
    expect(composed).toMatchObject({ ok: false, status: 409, code: "metering_disabled" });
    expect(runtime.root.registry.size).toBe(before);
  });

  it("refuses with 503 when the plugin's state cannot be read", async () => {
    await expect(composeUsageEstimate({ supabase: person("unreadable"), organizationId: ORG_A })).resolves.toMatchObject({
      ok: false,
      status: 503,
      code: "metering_gate_unavailable",
    });
  });

  it("checks access first, so a caller without it learns nothing about the plugin", async () => {
    const outsider = person(false);
    await expect(composeUsageEstimate({ supabase: outsider, organizationId: ORG_B })).resolves.toMatchObject({
      ok: false,
      status: 403,
    });
    expect(outsider.rpc).not.toHaveBeenCalled();

    const signedOut = fakeClient({ userId: null, organizationId: ORG_A, microgrids: [], pluginState: false });
    await expect(composeUsageEstimate({ supabase: signedOut, organizationId: ORG_A })).resolves.toMatchObject({
      ok: false,
      status: 401,
    });
    expect(signedOut.rpc).not.toHaveBeenCalled();
  });

  it("composes while the plugin is on", async () => {
    const composed = await composeUsageEstimate({ supabase: person(true), organizationId: ORG_A });
    expect(composed.ok).toBe(true);
    if (composed.ok) await composed.data.dispose();
  });
});
