import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "cordis";
import { ASSISTANT_PLUGIN, MGM_BUNDLED_PLUGINS, isEnabledByDefault } from "@/lib/plugins/bundled";
import { PROCEDURE_VERSION } from "@/lib/assistant/model/procedure";
import type { ModelProviderRegistry } from "@/lib/assistant/model/providers";
import { DEFAULT_MODEL } from "@/lib/config/model-provider";
import { MODEL_CONFIG_VERSION } from "../messages-api";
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

  it("makes a port whose only way out is the platform's fetch, to the provider's host, with the key in its one header", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
    const { modelProviders } = await getMgmRuntime();
    const port = modelProviders.create("anthropic", { model: "model-1" });
    const stub = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 400 }));
    await expect(port.next({ step: 1, tools: [], observations: [] }, new AbortController().signal)).rejects.toMatchObject({ code: "bad_request" });
    expect(stub).toHaveBeenCalledTimes(1);
    const [url, init] = stub.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>)["x-api-key"]).toBe(KEY);
    stub.mockRestore();
  });

  it("makes no network call in registering or in building a port, and a test that forgets to replace fetch is stopped before the provider", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
    const { modelProviders } = await getMgmRuntime();
    modelProviders.create("anthropic", { model: "model-1" });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    // The guard of src/test/no-model-egress.ts, which every test runs under.
    await expect(globalThis.fetch("https://api.anthropic.com/v1/messages", { method: "POST" })).rejects.toThrow(/must not call the model provider/);
    await expect(globalThis.fetch("https://eu.api.anthropic.com/v1/messages")).rejects.toThrow(/must not call the model provider/);
  });

  describe("the model it is configured with", () => {
    it("is Sonnet 5.5 by default, named in the run identity with the harness, the procedure and the configuration versions", async () => {
      vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
      vi.stubEnv("MGM_ANTHROPIC_MODEL", "");
      const chosen = (await getMgmRuntime()).modelProviders.chosen();
      expect(chosen).toEqual({
        name: "anthropic",
        host: "api.anthropic.com",
        model: "claude-sonnet-5-5",
        identity: { harnessId: "messages-loop", harnessVersion: `1.${PROCEDURE_VERSION}`, modelConfigId: `claude-sonnet-5-5:${MODEL_CONFIG_VERSION}` },
      });
      expect(DEFAULT_MODEL).toBe("claude-sonnet-5-5");
    });

    it("is the setting's value when one is set, and the identity follows it", async () => {
      vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
      vi.stubEnv("MGM_ANTHROPIC_MODEL", "claude-opus-5-5");
      const chosen = (await getMgmRuntime()).modelProviders.chosen();
      expect(chosen?.model).toBe("claude-opus-5-5");
      expect(chosen?.identity.modelConfigId).toBe(`claude-opus-5-5:${MODEL_CONFIG_VERSION}`);
    });

    it.each(["two words", "Claude-Sonnet-5-5", "model\nname", "m".repeat(61), "-model", "model/x", "model.v2_x-1"])(
      "registers no provider when it is %j, rather than call another model than the one named, and the runtime still loads",
      async (value) => {
        vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
        vi.stubEnv("MGM_ANTHROPIC_MODEL", value);
        const runtime = await getMgmRuntime();
        expect(runtime.modelProviders.names()).toEqual([]);
        expect(runtime.meteringProviders.names()).toEqual(["openems"]);
        expect(runtime.fibers.map((fiber) => fiber.name)).toEqual(expect.arrayContaining(["anthropic-model", "payment-providers"]));
      },
    );

    it("registers the longest model name it accepts, whose config id still fits the run record", async () => {
      vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
      vi.stubEnv("MGM_ANTHROPIC_MODEL", `m${"0.-".repeat(19)}m9`);
      const { modelProviders } = await getMgmRuntime();
      expect(modelProviders.names()).toEqual([ANTHROPIC_PROVIDER_NAME]);
      expect(modelProviders.chosen()!.identity.modelConfigId).toMatch(/^[a-z0-9][a-z0-9._:/-]{0,63}$/);
    });

    it("is read with the key, when the root loads, and the identity is a run record's tokens", async () => {
      vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
      vi.stubEnv("MGM_ANTHROPIC_MODEL", "claude-sonnet-5-5");
      const { modelProviders } = await getMgmRuntime();
      vi.stubEnv("MGM_ANTHROPIC_MODEL", "claude-opus-5-5");
      expect(modelProviders.chosen()?.model).toBe("claude-sonnet-5-5");
      const identity = modelProviders.chosen()!.identity;
      expect(identity.harnessId).toMatch(/^[a-z0-9][a-z0-9._:/-]{0,63}$/);
      expect(identity.harnessVersion).toMatch(/^(?=.*[0-9])[a-z0-9]+([._-][a-z0-9]+){0,4}$/);
      expect(identity.modelConfigId).toMatch(/^[a-z0-9][a-z0-9._:/-]{0,63}$/);
    });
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
});
