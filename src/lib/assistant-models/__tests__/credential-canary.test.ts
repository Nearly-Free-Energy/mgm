/**
 * The credential canary for the model provider (#133 A3-11), in the style of
 * src/lib/gui/host/server/__tests__/credential-canary.ts: a synthetic key is
 * set as the installation's credential, and every output that a run, a log,
 * an error or an answer could carry is scanned for any form of it. No real
 * credential is used and no network call is made.
 *
 * The outputs scanned are the ones that exist while the adapter makes no
 * call: the registry's descriptions, its errors, the port's refusal, the
 * harness's outcome and trace for a run on the provider, the start-up log,
 * the runtime object, the plugin catalog (Settings), the OpenAPI document and
 * the Ask the assistant step in both its forms: the one it shows today
 * ("nothing is sent") and the one A3-12 will show (the provider's facts and the
 * retention warnings), which is scanned here directly because the host canary
 * (credential-canary.db.test.ts) prepares only the step the destination now
 * selects. When the adapter calls the vendor (A3-12), its request, its
 * errors and its logs join this list.
 */
import { randomBytes } from "node:crypto";
import { format, inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelProviderError } from "@/lib/assistant/model/providers";
import { createHarness } from "@/lib/assistant/harness/runner";
import { openApiDocument, renderOpenApi } from "@/lib/gui/host/server/openapi";
import { MGM_BUNDLED_PLUGINS } from "@/lib/plugins/bundled";
import { validateModelCredentialAtStartup } from "@/lib/config/model-provider";
import { createFmt } from "@/lib/gui/fmt";
import { ASSISTED_RUN_DESTINATION, assistCeremony } from "@/lib/operations/surface/assist-notice";
import { getMgmRuntime, resetMgmRuntimeForTests } from "@/lib/runtime/root";
import {
  BUDGETS,
  SCOPE,
  allow,
  reads,
  registry as toolRegistry,
} from "@/lib/assistant/harness/__tests__/fixtures";

vi.mock("@/lib/metering/openems-provider", () => ({
  createOpenEmsMeteringProvider: (supabase: unknown) => ({ kind: "openems", supabase }),
}));

const RANDOM = randomBytes(24).toString("hex");
const CANARY = `sk-ant-canary-${RANDOM}`;

function base64Cores(bytes: Buffer, encoding: "base64" | "base64url"): string[] {
  // The text of the bytes at each of three alignments, with the ends that depend on neighbours cut off.
  return [0, 1, 2].map((k) => {
    const text = Buffer.concat([Buffer.alloc(k), bytes]).toString(encoding);
    return text.slice(Math.ceil((4 * k) / 3), 4 * Math.floor((k + bytes.length) / 3));
  });
}

/** The plaintext, a cut-off copy of each end of its random part, and its hex, base64 and URL-encoded forms. */
function formsOf(plaintext: string): string[] {
  const plain = Buffer.from(plaintext, "utf8");
  const random = plaintext.slice(plaintext.lastIndexOf("-") + 1);
  return [
    plaintext,
    random.slice(0, 16),
    random.slice(-16),
    plain.toString("hex"),
    encodeURIComponent(plaintext),
    ...[...base64Cores(plain, "base64"), ...base64Cores(plain, "base64url")],
  ];
}

/** What Node prints for one console call: util.format, so an object argument shows its members, as Node does. */
function consoleText(calls: unknown[][]): string {
  return calls.map((call) => format(...call)).join("\n");
}

function assertNoCanary(text: string, where: string): void {
  const lower = text.toLowerCase();
  const found = formsOf(CANARY).find((form) => form.length > 0 && lower.includes(form.toLowerCase()));
  if (found !== undefined) throw new Error(`${where}: output carries the model credential canary (${found.slice(0, 12)}…)`);
}

/** A value as every way a program turns it into text, depth unbounded. */
function everyText(value: unknown): string {
  const seen: string[] = [inspect(value, { depth: null, showHidden: true, getters: true })];
  try {
    seen.push(JSON.stringify(value) ?? "");
  } catch {
    // A cycle or a bigint: the inspect text above still counts.
  }
  return seen.join("\n");
}

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await resetMgmRuntimeForTests();
});

describe("the canary scan itself", () => {
  it("finds the key in each of its forms and ignores text without it", () => {
    for (const form of formsOf(CANARY)) expect(() => assertNoCanary(`x ${form} y`, "self-test")).toThrow(/canary/);
    expect(() => assertNoCanary("an ordinary line", "self-test")).not.toThrow();
  });

  it("finds the key in a console call that logs an object holding it, which String() would print as [object Object]", () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    console.info({ key: CANARY });
    console.info("with a format", { nested: { key: CANARY } });
    expect(String(spy.mock.calls[0][0])).toBe("[object Object]");
    expect(() => assertNoCanary(consoleText(spy.mock.calls), "self-test")).toThrow(/canary/);
    spy.mockClear();
    console.info({ key: "not it" });
    expect(() => assertNoCanary(consoleText(spy.mock.calls), "self-test")).not.toThrow();
  });
});

describe("a configured provider carries its credential to no output", () => {
  it("not through the registry, the runtime object, the catalog or the OpenAPI document", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", CANARY);
    const runtime = await getMgmRuntime();
    expect(runtime.modelProviders.names()).toEqual(["anthropic"]);
    assertNoCanary(everyText(runtime.modelProviders), "registry");
    assertNoCanary(everyText(runtime.modelProviders.describe()), "registry description");
    assertNoCanary(everyText(runtime.fibers.map((fiber) => ({ name: fiber.name, state: fiber.state }))), "fibers");
    assertNoCanary(everyText(MGM_BUNDLED_PLUGINS), "plugin catalog");
    assertNoCanary(everyText(runtime.catalog.plugins), "runtime catalog");
    assertNoCanary(renderOpenApi(openApiDocument(runtime.mgmSurface.snapshot())), "OpenAPI document");
    assertNoCanary(everyText(runtime.mgmSurface.snapshot().nav), "surface navigation");
  });

  it("not through a port, its refusal or the registry's own errors", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", CANARY);
    const { modelProviders } = await getMgmRuntime();
    const port = modelProviders.create("anthropic", { model: "model-1" });
    assertNoCanary(everyText(port), "port");
    const errors: unknown[] = [];
    errors.push(await port.next({ step: 1, tools: [], observations: [] }, new AbortController().signal).catch((error) => error));
    for (const call of [
      () => modelProviders.create("nothing", { model: "model-1" }),
      () => modelProviders.create("anthropic", { model: CANARY + " not a model" }),
      () => modelProviders.register({ name: "anthropic", host: null, create: () => port }),
    ]) {
      try {
        call();
      } catch (error) {
        errors.push(error);
      }
    }
    expect(errors).toHaveLength(4);
    for (const error of errors) {
      expect(error).toBeInstanceOf(ModelProviderError);
      const e = error as Error;
      assertNoCanary(`${e.name} ${e.message} ${e.stack ?? ""} ${everyText(e)}`, "error");
    }
  });

  it("not through the harness's outcome or trace for a run on the provider", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", CANARY);
    const { modelProviders } = await getMgmRuntime();
    const harness = createHarness({
      registry: toolRegistry(),
      reads: reads(),
      model: modelProviders.create("anthropic", { model: "model-1" }),
    });
    const outcome = await harness.run(
      { scope: SCOPE },
      { budgets: BUDGETS, signal: new AbortController().signal, gate: allow },
    );
    // The adapter refuses, so the run stops on the adapter and proposes nothing.
    expect(outcome).toMatchObject({ status: "stopped", reason: "adapter_failed" });
    assertNoCanary(everyText(outcome), "harness outcome");
  });

  it("not through the Ask the assistant step, in the form it shows today or the form that names the provider", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", CANARY);
    await getMgmRuntime();
    const fmt = createFmt({ locale: "en-GB" });
    const none = assistCeremony("none", fmt);
    const provider = assistCeremony("provider", fmt);
    // The provider step is the one with facts and the retention warning: scan those, not only the "nothing is sent" form.
    expect(provider.facts.length).toBeGreaterThan(0);
    expect(provider.warnings.length).toBeGreaterThan(0);
    assertNoCanary(everyText(none), "assist step (none)");
    assertNoCanary(everyText(provider), "assist step (provider)");
    expect(assistCeremony(ASSISTED_RUN_DESTINATION, fmt)).toEqual(ASSISTED_RUN_DESTINATION === "none" ? none : provider);
  });

  it("not through any console output while the root loads and the start-up check runs", async () => {
    const spies = (["error", "warn", "info", "log", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", CANARY);
    await getMgmRuntime();
    validateModelCredentialAtStartup(ASSISTED_RUN_DESTINATION);
    validateModelCredentialAtStartup("provider");
    const logged = consoleText(spies.flatMap((spy) => spy.mock.calls));
    expect(logged).toContain("MGM_ANTHROPIC_API_KEY");
    assertNoCanary(logged, "console");
  });

  it("nor an unusable value, which is logged by the variable's name alone", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = `${CANARY} with a space`;
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", bad);
    validateModelCredentialAtStartup(ASSISTED_RUN_DESTINATION);
    expect(error).toHaveBeenCalledTimes(1);
    assertNoCanary(consoleText(error.mock.calls), "console");
    const runtime = await getMgmRuntime();
    expect(runtime.modelProviders.names()).toEqual([]);
    assertNoCanary(everyText(runtime.modelProviders), "registry");
  });
});
