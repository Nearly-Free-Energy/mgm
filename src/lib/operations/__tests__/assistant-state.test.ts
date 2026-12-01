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
  it("is true for each investigation while the assistant is on", async () => {
    pluginOn.mockResolvedValue(true);
    expect(await assist.available!(request(ORG), IDS)).toEqual({ [IDS[0]]: true, [IDS[1]]: true });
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
