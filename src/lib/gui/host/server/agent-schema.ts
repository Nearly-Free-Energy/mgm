import "server-only";

/**
 * Strict schemas for what the GUI host answers an agent client, the person's
 * own assistant reading MGM through the assistant bridge (RFC #259 D1): an
 * assistant's view and signals (AssistantView and AssistantSignals in
 * ./assistant-read.ts) and the agent listing (AgentPlaces in
 * ./agent-places.ts). The host parses each answer with its schema before it
 * sends it (./agent-read.ts, ./agent-places.ts), and the OpenAPI document
 * (./openapi.ts) describes the answers from the same schemas.
 *
 * They are the host's, not the GUI contract's (../../contract.ts): no
 * interface renders them. __tests__/agent-schema.test.ts checks that each
 * schema's output type equals its type in the module that builds the answer.
 */
import { z } from "zod";
import { extSchemaName, idSchema, modelSchemas, signalSchema } from "./model-schema";

const hint = z.enum(["section", "tab", "tile"]);

/** A refusal inside an answer: HostFailure in ./view.ts. */
const hostFailureSchema = z.strictObject({
  ok: z.literal(false),
  status: z.int().min(400).max(599),
  code: z.string().min(1),
  message: z.string(),
  retryAfter: z.int().positive().optional(),
});

const OMITTED = { attached: true, signals: true, live: true } as const;

/** A view model without its attached views, signals and polling hints: AssistantViewModel. */
export const assistantViewModelSchema = z.discriminatedUnion("kind", [
  modelSchemas.collection.omit(OMITTED),
  modelSchemas.record.omit(OMITTED),
  modelSchemas.metrics.omit(OMITTED),
  modelSchemas.feed.omit(OMITTED),
  modelSchemas.flow.omit(OMITTED),
]);

const withheldSchema = z.discriminatedUnion("what", [
  z.strictObject({ what: z.literal("view"), view: idSchema, title: z.string(), hint, note: z.string() }),
  z.strictObject({ what: z.literal("embed"), entry: z.string(), note: z.string() }),
  z.strictObject({ what: z.literal("field"), path: z.string(), note: z.string() }),
]);

/**
 * AssistantView. An attached view's outcome holds another AssistantView, so
 * the schema refers back to itself; its output type is checked against
 * AssistantView in the test, not here, since a self-referring zod schema
 * needs its type written out.
 */
export const assistantViewSchema: z.ZodType = z.strictObject({
  type: z.literal("assistant-view"),
  view: idSchema,
  org: z.string().min(1).nullable(),
  unit: z.string().min(1).optional(),
  cost: z.enum(["db", "vendor"]),
  ext: extSchemaName.nullable(),
  model: assistantViewModelSchema,
  attached: z.array(
    z.strictObject({
      view: idSchema,
      title: z.string(),
      hint,
      outcome: z.union([z.strictObject({ ok: z.literal(true), value: z.lazy(() => assistantViewSchema) }), hostFailureSchema]),
    }),
  ),
  withheld: z.array(withheldSchema),
});

const [alarm, yourMove, proposal, question, info] = signalSchema.options;

/** A signal without a proposal's action: AssistantSignal. */
export const assistantSignalSchema = z.discriminatedUnion("kind", [alarm, yourMove, proposal.omit({ action: true }), question, info]);

export const assistantSignalsSchema = z.strictObject({
  type: z.literal("assistant-signals"),
  org: z.string().min(1),
  count: z.int().nonnegative(),
  attention: z.int().nonnegative(),
  top: z.array(assistantSignalSchema),
  checked: z.array(idSchema),
  unchecked: z.array(idSchema),
  off: z.array(idSchema),
});

const place = { id: z.string().min(1), name: z.string() };

export const agentPlacesSchema = z.strictObject({
  type: z.literal("agent-places"),
  organizations: z.array(
    z.strictObject({
      ...place,
      communities: z.array(
        z.strictObject({
          ...place,
          microgrids: z.array(z.strictObject({ ...place, edges: z.array(z.strictObject(place)) })),
        }),
      ),
      views: z.array(z.strictObject({ id: idSchema, path: z.string().min(1) })),
      watchers: z.array(idSchema),
      truncated: z.boolean(),
    }),
  ),
  units: z.array(z.strictObject({ id: z.string().min(1), views: z.array(z.strictObject({ id: idSchema, path: z.string().min(1) })) })),
});
