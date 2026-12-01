/**
 * The schemas of what the host answers an agent client (../agent-schema.ts)
 * against the types the answers are built as. `npx tsc --noEmit` checks the
 * first block: AgentPlaces and AssistantSignals must equal their schema's
 * output type, and AssistantView's model and withheld parts theirs. The
 * whole AssistantView refers to itself, so its schema is typed loosely; the
 * runtime cases show what it refuses.
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import { agentPlacesSchema, assistantSignalsSchema, assistantViewModelSchema, assistantViewSchema } from "../agent-schema";
import type { AgentPlaces } from "../agent-places";
import type { AssistantSignals, AssistantViewModel } from "../assistant-read";
import type { Json, ViewModel } from "../../../contract";

/** As in model-schema.test.ts: compared property by property, identical rather than assignable both ways. */
type Flat<T> = T extends object ? { [K in keyof T]: Inner<T[K]> } : T;
type Inner<T> = Assignable<T, Json> extends true ? T : Assignable<T, ViewModel> extends true ? T : Flat<T>;
type Assignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B> ? 1 : 2 ? true : false;

describe("the agent schemas' types", () => {
  it("match the answers' types", () => {
    expectTypeOf<Same<z.output<typeof agentPlacesSchema>, AgentPlaces>>().toEqualTypeOf<true>();
    expectTypeOf<Same<z.output<typeof assistantSignalsSchema>, AssistantSignals>>().toEqualTypeOf<true>();
    expectTypeOf<Same<z.output<typeof assistantViewModelSchema>, AssistantViewModel>>().toEqualTypeOf<true>();
  });
});

const ORG = "e7100000-0000-4000-8000-000000000001";
const model = {
  type: "view",
  view: "metering.day",
  kind: "metrics",
  body: { tiles: [] },
  title: "The day",
  org: ORG,
  trail: [],
  actions: [],
  links: [],
};
const answer = { type: "assistant-view", view: "metering.day", org: ORG, cost: "db", ext: null, model, attached: [], withheld: [] };

describe("assistantViewSchema", () => {
  it("takes an assistant's view, with an attached view's outcome either way", () => {
    const attached = [
      { view: "metering.other", title: "Other", hint: "section", outcome: { ok: true, value: answer } },
      { view: "metering.gone", title: "Gone", hint: "tab", outcome: { ok: false, status: 404, code: "gui_not_found", message: "Not here." } },
    ];
    expect(assistantViewSchema.safeParse({ ...answer, attached }).success).toBe(true);
  });

  it.each([
    ["a model that still lists attached views", { ...answer, model: { ...model, attached: [] } }],
    ["a model that carries signals", { ...answer, model: { ...model, signals: { type: "signals", org: ORG, count: 0, top: [], checked: [], unchecked: [] } } }],
    ["a key the type does not name", { ...answer, person: "m@test.local" }],
  ])("refuses %s", (_label, value) => {
    expect(assistantViewSchema.safeParse(value).success).toBe(false);
  });
});

describe("agentPlacesSchema", () => {
  it("refuses a key the listing does not name, such as an email", () => {
    const org = { id: ORG, name: "Alpha", communities: [], views: [], watchers: [], truncated: false };
    expect(agentPlacesSchema.safeParse({ type: "agent-places", organizations: [org], units: [] }).success).toBe(true);
    expect(agentPlacesSchema.safeParse({ type: "agent-places", organizations: [{ ...org, email: "m@test.local" }], units: [] }).success).toBe(false);
  });

  it("names a unit by its id alone, refusing its label or the tenant's name", () => {
    const unit = { id: "e7100000-0000-4000-8009-000000000001", views: [{ id: "tenant.home", path: "/my" }] };
    expect(agentPlacesSchema.safeParse({ type: "agent-places", organizations: [], units: [unit] }).success).toBe(true);
    for (const extra of [{ label: "A1" }, { name: "Renter" }, { organization: ORG }])
      expect(agentPlacesSchema.safeParse({ type: "agent-places", organizations: [], units: [{ ...unit, ...extra }] }).success).toBe(false);
  });
});
