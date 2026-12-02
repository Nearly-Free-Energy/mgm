/**
 * The credential canary for the model provider (#133 A3-11), in the style of
 * src/lib/gui/host/server/__tests__/credential-canary.ts: a synthetic key is
 * set as the installation's credential, and every output that a run, a log,
 * an error or an answer could carry is scanned for any form of it. No real
 * credential is used and no network call is made.
 *
 * The outputs scanned are the registry's descriptions, its errors, the
 * adapter's calls (every request it makes through a stand-in for the
 * platform's `fetch`, its errors for each kind of failure, the log line it
 * writes for each call), the harness's outcome and trace for a run on the
 * provider, the start-up log, the runtime object, the plugin catalog
 * (Settings), the OpenAPI document and the Ask the assistant step in both its
 * forms, "nothing is sent" and the provider's facts and retention warnings.
 * The key may be in exactly one place, the `x-api-key` header of a request
 * the adapter makes; the test says so and then looks everywhere else.
 */
import { randomBytes } from "node:crypto";
import { format, inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelProviderError } from "@/lib/assistant/model/providers";
import { createHarness } from "@/lib/assistant/harness/runner";
import { ModelCallError } from "../messages-api";
import { caseReads, failure, fixture, json, registry as productionRegistry, resultText, syntheticCase, type Case } from "./adapter-helpers";
import { openApiDocument, renderOpenApi } from "@/lib/gui/host/server/openapi";
import { MGM_BUNDLED_PLUGINS } from "@/lib/plugins/bundled";
import { validateModelCredentialAtStartup } from "@/lib/config/model-provider";
import { createFmt } from "@/lib/gui/fmt";
import { ASSISTED_RUN_DESTINATION, assistCeremony } from "@/lib/operations/surface/assist-notice";
import { getMgmRuntime, resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { BUDGETS, SCOPE, allow } from "@/lib/assistant/harness/__tests__/fixtures";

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

  it("not through a port, its errors for every kind of failure or the registry's own errors", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", CANARY);
    const { modelProviders } = await getMgmRuntime();
    const port = modelProviders.create("anthropic", { model: "model-1" });
    assertNoCanary(everyText(port), "port");
    const errors: unknown[] = [];
    const first = () => ({ step: 1, tools: productionRegistry().describe(), observations: [] });
    // The port reaches the provider through the platform's fetch, which the test replaces; every status the adapter reads is tried.
    const statuses: [number, string][] = [[429, "error-429.json"], [529, "error-529.json"], [500, "error-500.json"], [401, "error-401.json"], [400, "error-400.json"]];
    const stub = vi.spyOn(globalThis, "fetch");
    for (const [status, file] of statuses) {
      // Every body names this run's canary, in place of the fixture's fixed key or after its message, so an error that copied the body would carry it.
      const parsed = fixture(file) as { error: { message: string } };
      const message = parsed.error.message.replaceAll("sk-ant-canary-0123456789abcdef", CANARY);
      parsed.error.message = message.includes(CANARY) ? message : `${message} (key ${CANARY})`;
      const body = JSON.stringify(parsed);
      stub.mockImplementation(async () => new Response(body, { status, headers: { "content-type": "application/json", "x-should-retry": "false" } }));
      errors.push(await modelProviders.create("anthropic", { model: "model-1" }).next(first(), new AbortController().signal).catch((error) => error));
    }
    stub.mockImplementation(async () => {
      throw new TypeError(`fetch failed for ${CANARY}`);
    });
    // A network failure is tried again after short waits, which a fake clock lets pass.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const failing = modelProviders.create("anthropic", { model: "model-1" }).next(first(), new AbortController().signal).catch((error) => error);
      await vi.advanceTimersByTimeAsync(5_000);
      errors.push(await failing);
    } finally {
      vi.useRealTimers();
    }
    expect(errors).toHaveLength(6);
    for (const error of errors) {
      expect(error).toBeInstanceOf(ModelCallError);
      const e = error as Error;
      assertNoCanary(`${e.name} ${e.message} ${e.stack ?? ""} ${everyText(e)}`, "adapter error");
    }

    const registryErrors: unknown[] = [];
    for (const call of [
      () => modelProviders.create("nothing", { model: "model-1" }),
      () => modelProviders.create("anthropic", { model: CANARY + " not a model" }),
      () => modelProviders.register({ name: "anthropic", host: null, model: "model-1", identity: { harnessId: "x", harnessVersion: "1", modelConfigId: "x:c1" }, create: () => port }),
      () => modelProviders.register({ name: "other", host: null, model: `${CANARY} x`, identity: { harnessId: CANARY, harnessVersion: "1", modelConfigId: "x:c1" }, create: () => port }),
    ]) {
      try {
        call();
      } catch (error) {
        registryErrors.push(error);
      }
    }
    expect(registryErrors).toHaveLength(4);
    for (const error of registryErrors) {
      expect(error).toBeInstanceOf(ModelProviderError);
      const e = error as Error;
      assertNoCanary(`${e.name} ${e.message} ${e.stack ?? ""} ${everyText(e)}`, "error");
    }
  });

  it("not through the requests the adapter makes, the log lines it writes or the outcome and trace of a run on the provider", async () => {
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", CANARY);
    const synthetic: Case = await syntheticCase();
    const { modelProviders } = await getMgmRuntime();
    const spies = (["error", "warn", "info", "log", "debug"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
    const requests: { url: string; headers: Record<string, string>; body: string }[] = [];
    const replies = [fixture("reply-read.json"), fixture("reply-calc.json"), fixture("reply-final.json", { RESULT: resultText(synthetic.result) })];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      requests.push({ url: String(url), headers: { ...((init?.headers as Record<string, string>) ?? {}) }, body: String(init?.body) });
      return json(replies[requests.length - 1]);
    });
    const harness = createHarness({
      registry: productionRegistry(),
      reads: caseReads(synthetic),
      model: modelProviders.create("anthropic", { model: "claude-sonnet-5-5" }),
    });
    const outcome = await harness.run({ scope: SCOPE }, { budgets: BUDGETS, signal: new AbortController().signal, gate: allow });
    expect(outcome.status).toBe("proposed");
    expect(requests).toHaveLength(3);
    // The key is in the one header the provider needs, and in no other part of a request.
    for (const request of requests) {
      expect(request.headers["x-api-key"]).toBe(CANARY);
      const others = { ...request.headers };
      delete others["x-api-key"];
      assertNoCanary(`${request.url}\n${request.body}\n${everyText(others)}`, "request outside its key header");
    }
    assertNoCanary(everyText(outcome), "harness outcome");
    const lines = spies.flatMap((spy) => spy.mock.calls);
    assertNoCanary(consoleText(lines), "console");
    // What it did write is one line per call: counts and a closed outcome.
    expect(lines.map((call) => String(call[0])).filter((line) => line.includes("assistant.model_call"))).toHaveLength(3);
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
