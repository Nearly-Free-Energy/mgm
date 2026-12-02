/**
 * What a page offers while the assistant plugin is on (#133 A3-8): the state
 * read (../assistant-state.ts) and the assist action's `available()`, with the
 * plugin state replaced. The routes ask the real gate (assist-gate.test.ts);
 * this is what decides only what is offered.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ActionRequest } from "@/lib/gui/surface";

const pluginOn = vi.fn<(client: unknown, org: string, plugin: string) => Promise<boolean>>();
vi.mock("@/lib/plugins/state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plugins/state")>()),
  isPluginEnabledForOrg: (client: unknown, org: string, plugin: string) => pluginOn(client, org, plugin),
}));

// The run record the action also reads (through the read-only composer, which this replaces).
const history = vi.fn();
const dispose = vi.fn(async () => {});
const compose = vi.fn();
vi.mock("../compose", () => ({ composeOperationsReader: (options: unknown) => compose(options) }));

import { ASSISTANT_RUN_CAP } from "../assistant-run";
import { ASSIST_RUN_EXISTS_REASON, ASSIST_RUN_UNKNOWN_REASON, RUN_CAP_SPENT_WORDS } from "../copy";
import { ASSISTANT_OFF_REASON, ASSISTANT_UNKNOWN_REASON, assistantState } from "../assistant-state";
import { OPERATIONS_SURFACE } from "../surface";

const ORG = "00000000-0000-4000-8000-0000000000a0";
const supabase = {} as SupabaseClient;
const assist = OPERATIONS_SURFACE.actions!.find((a) => a.id === "operations.assist-investigation")!;
const IDS = ["00000000-0000-4000-8000-0000000000c1", "00000000-0000-4000-8000-0000000000c2"];
const request = (organizationId: string | null) => ({ supabase, organizationId }) as unknown as ActionRequest;

// Braces: a beforeEach that returns a function (the mock) has it called after the test as its teardown.
beforeEach(() => {
  pluginOn.mockReset();
  history.mockReset().mockResolvedValue({ ok: true, data: { investigation: {}, run: null, startedLast24h: 0 } });
  dispose.mockClear();
  compose.mockReset().mockResolvedValue({ ok: true, data: { operations: { getAssistantRunHistory: history }, scope: {}, dispose } });
});

describe("assistantState", () => {
  it("reads the assistant plugin's state for the organization on the caller's own client", async () => {
    pluginOn.mockResolvedValue(true);
    expect(await assistantState(supabase, ORG)).toBe("on");
    expect(pluginOn).toHaveBeenCalledWith(supabase, ORG, "assistant");
    pluginOn.mockResolvedValue(false);
    expect(await assistantState(supabase, ORG)).toBe("off");
  });

  it("says unknown, never off or on, when the state cannot be read", async () => {
    pluginOn.mockRejectedValue(new Error("down"));
    expect(await assistantState(supabase, ORG)).toBe("unknown");
  });
});

describe("the assist action's available()", () => {
  it("is true for each investigation while the assistant is on and it has no run and the cap has room", async () => {
    pluginOn.mockResolvedValue(true);
    expect(await assist.available!(request(ORG), IDS)).toEqual({ [IDS[0]]: true, [IDS[1]]: true });
    expect(history.mock.calls.map((c) => c[0])).toEqual(IDS);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("gives the reason for an investigation that has its run, one in an organization at its cap, and one whose record cannot be read", async () => {
    pluginOn.mockResolvedValue(true);
    history
      .mockResolvedValueOnce({ ok: true, data: { investigation: {}, run: { status: "stopped_budget" }, startedLast24h: 1 } })
      .mockResolvedValueOnce({ ok: true, data: { investigation: {}, run: null, startedLast24h: ASSISTANT_RUN_CAP } });
    expect(await assist.available!(request(ORG), IDS)).toEqual({ [IDS[0]]: ASSIST_RUN_EXISTS_REASON, [IDS[1]]: RUN_CAP_SPENT_WORDS });
    history.mockResolvedValue({ ok: false, status: 503, code: "operations_unavailable", message: "x" });
    expect(await assist.available!(request(ORG), IDS)).toEqual({ [IDS[0]]: ASSIST_RUN_UNKNOWN_REASON, [IDS[1]]: ASSIST_RUN_UNKNOWN_REASON });
    compose.mockResolvedValue({ ok: false, status: 403, code: "operations_forbidden", message: "x" });
    expect(await assist.available!(request(ORG), IDS)).toEqual({ [IDS[0]]: ASSIST_RUN_UNKNOWN_REASON, [IDS[1]]: ASSIST_RUN_UNKNOWN_REASON });
  });

  it("reads no run while the assistant is off or cannot be checked", async () => {
    pluginOn.mockResolvedValue(false);
    await assist.available!(request(ORG), IDS);
    pluginOn.mockRejectedValue(new Error("down"));
    await assist.available!(request(ORG), IDS);
    expect(compose).not.toHaveBeenCalled();
  });

  it("gives the reason for each while the assistant is off, or cannot be checked, or there is no organization", async () => {
    pluginOn.mockResolvedValue(false);
    expect(await assist.available!(request(ORG), IDS)).toEqual({ [IDS[0]]: ASSISTANT_OFF_REASON, [IDS[1]]: ASSISTANT_OFF_REASON });
    pluginOn.mockRejectedValue(new Error("down"));
    expect(await assist.available!(request(ORG), IDS)).toEqual({ [IDS[0]]: ASSISTANT_UNKNOWN_REASON, [IDS[1]]: ASSISTANT_UNKNOWN_REASON });
    const none = await assist.available!(request(null), IDS);
    expect(Object.values(none).every((reason) => typeof reason === "string")).toBe(true);
    expect(pluginOn).toHaveBeenCalledTimes(2);
  });
});
