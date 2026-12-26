// @vitest-environment jsdom
/**
 * The rules page's "Change" forms saved unchanged: the kit's form built from
 * the set-rule action's input, as the host describes it, started from each
 * row's prefill, sends a body that SetRuleBody parses and ruleInputOf takes.
 * The form draws every field of the one action, warn levels included, and
 * sends a list with no rows as `[]` whatever the detector.
 */
import "@/test/gui-setup";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormProps, Json } from "@/lib/gui/contract";
import { describeInput } from "@/lib/gui/host/server/input-spec";
import { ActionForm } from "@/lib/gui/kit/action-form";
import type { ActionDef } from "@/lib/gui/surface";
import { SetRuleBody, ruleInputOf, SET_RULE_BODY_VERSION } from "../../schemas";
import { MONITORING_SURFACE } from "../../surface";
import { RULES_LOADED_EXAMPLES } from "../examples";
import { SET_RULE_ACTION } from "../names";

afterEach(cleanup);

const def = (MONITORING_SURFACE.actions as ActionDef[]).find((a) => a.id === SET_RULE_ACTION.id)!;

/** The body the form reads, unchanged from its starting values. */
function saved(prefill: Json): Json | null {
  const bound: { read: (() => Json | null) | null } = { read: null };
  render(
    <ActionForm
      spec={{ type: "spec", id: def.id, title: def.title, confirm: "confirm", inputVersion: SET_RULE_BODY_VERSION, input: describeInput(def) }}
      actionRef={{ action: def.id, params: {}, label: "Save", enabled: true }}
      model={null}
      initial={prefill}
      busy={false}
      error={null}
      submit={vi.fn<FormProps["submit"]>()}
      cancel={vi.fn()}
      bind={(read) => {
        if (read) bound.read = read;
      }}
    />,
  );
  const body = bound.read?.() ?? null;
  cleanup();
  return body;
}

describe("the rules page's set-rule forms", () => {
  // Every row whose prefill is a whole rule: a stored or default rule. A
  // battery rule never entered starts with its checks and quiet period but
  // no levels, which the route requires, so it is not one.
  const whole = (prefill: unknown) => {
    const parsed = SetRuleBody.safeParse(prefill);
    return parsed.success && ruleInputOf(parsed.data).ok;
  };
  const rows = RULES_LOADED_EXAMPLES.flatMap((model) => model.actions ?? [])
    .filter((ref) => ref.action === SET_RULE_ACTION.id && whole(ref.prefill))
    .map((ref) => [ref.label, ref.prefill as Json] as const);

  it("covers every detector", () => {
    expect(new Set(rows.map(([, prefill]) => (prefill as { detector: string }).detector))).toEqual(
      new Set(["gateway-offline", "grid-outage", "battery-charge", "battery-voltage", "meter-voltage"]),
    );
  });

  it.each(rows)("%s, saved unchanged, sends a body the route takes", (_label, prefill) => {
    const body = saved(prefill);
    expect(body).not.toBeNull();
    // The form's list field is always sent, as [] when it has no rows.
    expect(body).toHaveProperty("warn_levels");
    const parsed = SetRuleBody.parse(body);
    expect(ruleInputOf(parsed)).toMatchObject({ ok: true, input: { detector: (prefill as { detector: string }).detector } });
  });
});
