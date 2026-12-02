/**
 * The confirmation step of Ask the assistant (#133 A3-11; ADR-009 decision 5,
 * one switch): an external action whose prepare names the provider and what is
 * sent, answers only while the assistant plugin is on, and, while the only
 * registered harness is the scripted double, says nothing leaves. The
 * registration test (assisted-step.test.ts) fails when a harness that reaches
 * a model is registered with the destination still "none".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createFmt } from "@/lib/gui/fmt";
import type { ActionRequest } from "@/lib/gui/surface";
import { ANTHROPIC_HOST } from "@/lib/config/model-provider";

const pluginOn = vi.fn<(client: unknown, org: string, plugin: string) => Promise<boolean>>();
vi.mock("@/lib/plugins/state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plugins/state")>()),
  isPluginEnabledForOrg: (client: unknown, org: string, plugin: string) => pluginOn(client, org, plugin),
}));

import { ASSISTANT_OFF_REASON, ASSISTANT_UNKNOWN_REASON } from "../assistant-state";
import { OPERATIONS_SURFACE } from "../surface";
import {
  ASSISTED_RUN_DESTINATION,
  ASSIST_NEVER_SENDS,
  ASSIST_PROVIDER_NAME,
  ASSIST_RETENTION,
  ASSIST_SENDS,
  assistCeremony,
  prepareAssist,
} from "../surface/assist-notice";

const ORG = "00000000-0000-4000-8000-0000000000a0";
const fmt = createFmt({ locale: "en-GB" });
const request = (organizationId: string | null) =>
  ({ supabase: {} as SupabaseClient, organizationId, fmt }) as unknown as ActionRequest;
const assist = OPERATIONS_SURFACE.actions!.find((a) => a.id === "operations.assist-investigation")!;

// Braces: a beforeEach that returns a function (the mock) has it called after the test as its teardown.
beforeEach(() => {
  pluginOn.mockReset();
});

const textOf = (value: unknown) => (value as { text: string }).text;

describe("the assist action", () => {
  it("is an external action: it confirms, is prepared, and is the person's own", () => {
    expect(assist.risk).toBe("external");
    expect(assist.confirm).toBe("confirm");
    expect(assist.humanOnly).toBe(true);
    expect(assist.prepare).toBe(prepareAssist);
  });
});

describe("the step while the harness reaches no provider", () => {
  it("says nothing is sent to a model provider and names none", () => {
    const step = assistCeremony("none", fmt);
    expect(step.statement).toContain("Nothing is sent to a model provider.");
    expect(step.facts).toEqual([]);
    expect(JSON.stringify(step)).not.toContain(ANTHROPIC_HOST);
  });
});

describe("the step once the harness reaches the provider", () => {
  const step = assistCeremony("provider", fmt);
  const facts = Object.fromEntries(step.facts.map((f) => [f.label, textOf(f.value)]));

  it("names the provider and the address the key is sent to", () => {
    expect(ASSIST_PROVIDER_NAME).toBe("Anthropic");
    expect(step.statement).toContain(`${ASSIST_PROVIDER_NAME} (${ANTHROPIC_HOST})`);
    expect(facts["Provider"]).toBe(`${ASSIST_PROVIDER_NAME} (${ANTHROPIC_HOST})`);
  });

  it("says what is sent, what never is, and what the provider also sees", () => {
    expect(facts["What is sent"]).toBe(ASSIST_SENDS);
    expect(facts["Never sent"]).toBe(ASSIST_NEVER_SENDS);
    expect(facts["The provider also sees"]).toContain("address");
    expect(facts["The provider also sees"]).toContain("the model requested");
  });

  it("says nothing is sent before the person confirms, and marks the retention claim unverified", () => {
    expect(step.statement).toContain("Nothing is sent before you confirm.");
    expect(step.warnings).toContain(ASSIST_RETENTION);
    expect(ASSIST_RETENTION).toContain("Unverified");
    expect(step.warnings.join(" ")).toContain("never what was sent or answered");
  });

  it("holds no tenant name or id, device name, payment or credential word as something sent", () => {
    // A tenant meter's counter readings, by device id, are sent on purpose (A3-5, A3-8); a tenant is not.
    expect(ASSIST_SENDS).not.toMatch(/tenant (names?|ids?|contact)|payment|billing|password|credential|device names/i);
    expect(ASSIST_SENDS).toContain("Devices go by id only.");
  });

  it("names what ADR-009 decision 5 lists beyond the readings: tenant meters' readings by device id, record ids, codes and citations, tool definitions and the conversation", () => {
    for (const text of [
      "tool definitions",
      "the conversation so far",
      "each tenant meter's counter readings by device id",
      "closed codes and citations",
      "the ids of the investigation and its evidence records",
    ]) {
      expect(ASSIST_SENDS, text).toContain(text);
    }
  });

  it("words the names as the Settings copy and ADR-009 do: it may include them, not that the page carries them", () => {
    expect(ASSIST_SENDS).toContain("may include the names of the organization, community, microgrid and edges");
    expect(ASSIST_SENDS).not.toContain("where the investigation's page carries them");
  });

  it("asks for nothing to tick or type: the confirm click is the consent", () => {
    expect(step.acknowledgements).toEqual([]);
    expect(step.typed).toBeUndefined();
  });
});

describe("prepareAssist", () => {
  it("answers the step for the destination only while the assistant is on", async () => {
    pluginOn.mockResolvedValue(true);
    const answer = await prepareAssist(request(ORG));
    expect(answer).toEqual({ ok: true, model: assistCeremony(ASSISTED_RUN_DESTINATION, fmt) });
    expect(pluginOn).toHaveBeenCalledWith(expect.anything(), ORG, "assistant");
  });

  it("refuses, saying nothing about what would be sent, while the assistant is off, cannot be checked or there is no organization", async () => {
    pluginOn.mockResolvedValue(false);
    expect(await prepareAssist(request(ORG))).toEqual({ ok: false, status: 409, message: ASSISTANT_OFF_REASON });
    pluginOn.mockRejectedValue(new Error("down"));
    expect(await prepareAssist(request(ORG))).toEqual({ ok: false, status: 503, message: ASSISTANT_UNKNOWN_REASON });
    expect(await prepareAssist(request(null))).toMatchObject({ ok: false, status: 409 });
    expect(pluginOn).toHaveBeenCalledTimes(2);
  });
});
