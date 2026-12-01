import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "cordis";
import { ASSISTANT_PLUGIN, MGM_BUNDLED_PLUGINS, isEnabledByDefault } from "@/lib/plugins/bundled";
import { ModelProviderError, type ModelProviderRegistry } from "@/lib/assistant/model/providers";
import {
  ModelProvidersPlugin,
  PLATFORM_PLUGINS,
  getMgmRuntime,
  loadPlatformPlugins,
  resetMgmRuntimeForTests,
} from "@/lib/runtime/root";
import { openOrganizationScope, REQUEST_SERVICES } from "@/lib/runtime/scope";
import { AnthropicModelPlugin, ANTHROPIC_PROVIDER_NAME } from "../anthropic-plugin";
import { TEST_PROVIDER_NAME, TestModelProviderPlugin } from "../test-plugin";

vi.mock("@/lib/metering/openems-provider", () => ({
  createOpenEmsMeteringProvider: (supabase: unknown) => ({ kind: "openems", supabase }),
}));

const KEY = "sk-synthetic-plugin-test-0123456789";
const ORG = "550e8400-e29b-41d4-a716-44665544000a";

afterEach(async () => {
  vi.unstubAllEnvs();
  await resetMgmRuntimeForTests();
});

describe("the model provider registration", () => {
  it("registers no provider while no key is set, and MGM's runtime loads as before", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", "");
    const runtime = await getMgmRuntime();
    expect(runtime.modelProviders.names()).toEqual([]);
    expect(runtime.fibers.map((fiber) => fiber.name)).toEqual(
      expect.arrayContaining(["model-providers", "anthropic-model", "metering-providers", "payment-providers"]),
    );
    expect(runtime.meteringProviders.names()).toEqual(["openems"]);
  });

  it("registers the Anthropic provider while a usable key is set, and names the host its calls go to", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
    const runtime = await getMgmRuntime();
    expect(runtime.modelProviders.names()).toEqual([ANTHROPIC_PROVIDER_NAME]);
    expect(runtime.modelProviders.describe()).toEqual([{ name: "anthropic", host: "api.anthropic.com" }]);
  });

  it("reads the setting when the root loads, not afterwards", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", "");
    expect((await getMgmRuntime()).modelProviders.names()).toEqual([]);
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
    expect((await getMgmRuntime()).modelProviders.names()).toEqual([]);
    await resetMgmRuntimeForTests();
    expect((await getMgmRuntime()).modelProviders.names()).toEqual(["anthropic"]);
  });

  it.each(["two words", `${KEY}\nsecond line`, "k".repeat(513)])("registers none for an unusable value, %j", async (value) => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", value);
    expect((await getMgmRuntime()).modelProviders.names()).toEqual([]);
  });

  it("does not take the vendor's own variable as a setting", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", KEY);
    expect((await getMgmRuntime()).modelProviders.names()).toEqual([]);
  });

  it("undoes the registration when its fiber unloads", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
    const runtime = await getMgmRuntime();
    const fiber = runtime.fibers.find((f) => f.name === "anthropic-model");
    expect(runtime.modelProviders.has("anthropic")).toBe(true);
    await fiber?.dispose();
    expect(runtime.modelProviders.has("anthropic")).toBe(false);
  });

  it("makes a port that refuses every step, since the adapter makes no call yet", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
    const { modelProviders } = await getMgmRuntime();
    const port = modelProviders.create("anthropic", { model: "model-1" });
    await expect(port.next({ step: 1, tools: [], observations: [] }, new AbortController().signal)).rejects.toThrowError(
      expect.objectContaining({ code: "not_implemented" }),
    );
    await expect(port.next({ step: 1, tools: [], observations: [] }, new AbortController().signal)).rejects.toBeInstanceOf(
      ModelProviderError,
    );
  });

  it("makes no network call, in registering or in building a port", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
    const { modelProviders } = await getMgmRuntime();
    const port = modelProviders.create("anthropic", { model: "model-1" });
    await port.next({ step: 1, tools: [], observations: [] }, new AbortController().signal).catch(() => {});
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("the registry is a root service", () => {
  it("is not a request service, and a request scope sees the root's instance", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
    const runtime = await getMgmRuntime();
    expect(REQUEST_SERVICES as readonly string[]).not.toContain("modelProviders");
    const scope = await openOrganizationScope({
      organizationId: ORG,
      userId: "user-1",
      roles: [],
      supabase: { id: ORG } as never,
    });
    try {
      expect(scope.ctx.get("modelProviders")).toBe(runtime.modelProviders);
    } finally {
      await scope.dispose();
    }
  });
});

describe("the test double", () => {
  it("registers without a credential, in a root of its own, and is not one of the installation's platform plugins", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", "");
    expect(PLATFORM_PLUGINS).not.toContain(TestModelProviderPlugin);
    expect(PLATFORM_PLUGINS.map((plugin) => plugin.name)).not.toContain(TestModelProviderPlugin.name);
    expect(PLATFORM_PLUGINS).toContain(ModelProvidersPlugin);
    expect(PLATFORM_PLUGINS).toContain(AnthropicModelPlugin);
    const root = new Context();
    await loadPlatformPlugins(root, [ModelProvidersPlugin, TestModelProviderPlugin, AnthropicModelPlugin]);
    const registry = root.get("modelProviders") as ModelProviderRegistry;
    expect(registry.describe()).toEqual([{ name: TEST_PROVIDER_NAME, host: null }]);
    expect(registry.create(TEST_PROVIDER_NAME, { model: "model-1" })).toBeDefined();
  });

  it("is not in the installation's root, with or without a key", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
    expect((await getMgmRuntime()).modelProviders.has(TEST_PROVIDER_NAME)).toBe(false);
  });
});

describe("the assistant plugin", () => {
  it("stays off for an organization with no row, whether or not a key is set", () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
    expect(ASSISTANT_PLUGIN.defaultEnabled).toBe(false);
    expect(isEnabledByDefault(ASSISTANT_PLUGIN)).toBe(false);
    expect(MGM_BUNDLED_PLUGINS).toContain(ASSISTANT_PLUGIN);
  });

  it("states in Settings what leaves and to whom", () => {
    const copy = ASSISTANT_PLUGIN.description;
    for (const text of [
      "Anthropic (api.anthropic.com)",
      "readings",
      "ids of this organization, community, microgrid, edges and devices",
      "never sends tenant names, ids or contact details, device names, payment data, the EMS address or user name",
      "Anthropic's own terms",
      "never what was sent or answered",
      "Off until an organization manager turns it on",
    ]) {
      expect(copy).toContain(text);
    }
  });
});
