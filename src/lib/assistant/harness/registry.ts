/**
 * The tools a run may call, and the guard that decides which registries are
 * allowed to exist (#133 A3-1, ADR-007 decision 7, RFC #259 § 5).
 *
 * There are two kinds of tool and no third:
 *
 * - `view-read`: one fixed read of one view that the assistant read list
 *   (`src/lib/gui/assistant-reads.ts`) names. The view and its path
 *   parameters are part of the tool's definition, and each parameter is
 *   filled from the run's scope (`RunScope`: the microgrid and operation the
 *   server chose), so the model supplies no path, no view id and no link.
 * - `calculation`: a function from the rows this run's reads returned to an
 *   answer. Its id is on a closed list (`CALCULATION_IDS`), and the tool is
 *   that id and nothing more: the function is bound to the id in
 *   `calculations.ts`, so no caller supplies one. It receives rows and
 *   nothing else: no scope, no port, no id to read by. So a calculation is
 *   not a second way to reach MGM's records.
 *
 * `ToolRegistry.define` is the only way to make a registry, and it refuses
 * anything else, so a domain-data route that is neither is impossible to
 * register. It takes the set of readable view ids as a parameter: the test
 * feeds it from `ASSISTANT_READS`, and the production registry (`production.ts`)
 * is checked against that list in `__tests__/registry.test.ts`. "Listed" is
 * what this module can see; the mark on the view itself (`agent: "read"`) is
 * checked by the contribution check when the view registers. If an entry can
 * be listed without its view carrying the mark, or the reverse, this guard
 * must also be given the marked ids.
 *
 * Pure.
 */
import { RUN_SCOPE_FIELDS, type RunScope } from "./ports";
import { TOOL_ID_RE } from "./trace";

/** The calculations a registry may hold. A new one is a reviewed addition here. */
export const CALCULATION_IDS = ["investigate_stored"] as const;
export type CalculationId = (typeof CALCULATION_IDS)[number];

export type ToolId = string;

export type ViewReadTool = {
  readonly kind: "view-read";
  readonly id: ToolId;
  readonly view: string;
  /** Path parameter name to the scope field that fills it. */
  readonly params: Readonly<Record<string, keyof RunScope>>;
};

export type CalculationTool = {
  readonly kind: "calculation";
  readonly id: CalculationId;
};

export type ToolDef = ViewReadTool | CalculationTool;

export const REGISTRY_ERRORS = [
  "unknown_tool_kind",
  "unexpected_tool_field",
  "bad_tool_id",
  "duplicate_tool_id",
  "view_not_listed",
  "bad_view_params",
  "unknown_calculation",
] as const;
export type RegistryErrorCode = (typeof REGISTRY_ERRORS)[number];

/** Carries a code and the tool's id (which the registry's author wrote), never a value a model chose. */
export class RegistryError extends Error {
  constructor(
    readonly code: RegistryErrorCode,
    readonly toolId: string,
  ) {
    super(`tool registry refused ${toolId}: ${code}`);
    this.name = "RegistryError";
  }
}

const VIEW_READ_KEYS = ["kind", "id", "view", "params"];
const CALCULATION_KEYS = ["kind", "id"];
const PARAM_NAME_RE = /^[a-z][A-Za-z0-9]{0,31}$/;

/** The ids of the views an assistant may read, from the assistant read list (watchers are not views). */
export function readableViewIds(reads: readonly { readonly kind: string; readonly id: string }[]): ReadonlySet<string> {
  return new Set(reads.filter((read) => read.kind === "view").map((read) => read.id));
}

function exactKeys(tool: object, allowed: readonly string[]): boolean {
  const keys = Object.keys(tool);
  return keys.length === allowed.length && keys.every((key) => allowed.includes(key));
}

/**
 * Validates `raw` and returns a NEW tool built from the values it validated.
 * Each property is read once, into a local, and the local is both checked and
 * stored: a getter that answers a listed view the first time and another the
 * second cannot make the stored tool differ from the checked one, and the
 * stored `params` is a frozen copy, so the caller's object changing later
 * changes nothing.
 */
function check(raw: unknown, readableViews: ReadonlySet<string>): ToolDef {
  const tool = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const kind = tool.kind;
  const id = tool.id;
  const label = typeof id === "string" ? id : "(no id)";
  if (typeof id !== "string" || !TOOL_ID_RE.test(id)) throw new RegistryError("bad_tool_id", label);
  if (kind === "view-read") {
    if (!exactKeys(tool, VIEW_READ_KEYS)) throw new RegistryError("unexpected_tool_field", label);
    const view = tool.view;
    if (typeof view !== "string" || !readableViews.has(view)) throw new RegistryError("view_not_listed", label);
    const given = tool.params;
    if (typeof given !== "object" || given === null || Array.isArray(given)) throw new RegistryError("bad_view_params", label);
    const params: Record<string, keyof RunScope> = {};
    for (const [name, field] of Object.entries(given)) {
      if (!PARAM_NAME_RE.test(name) || !(RUN_SCOPE_FIELDS as readonly unknown[]).includes(field)) {
        throw new RegistryError("bad_view_params", label);
      }
      params[name] = field as keyof RunScope;
    }
    return Object.freeze({ kind: "view-read" as const, id, view, params: Object.freeze(params) });
  }
  if (kind === "calculation") {
    // A calculation is its id: a function, or any other field, is refused.
    if (!exactKeys(tool, CALCULATION_KEYS)) throw new RegistryError("unexpected_tool_field", label);
    if (!(CALCULATION_IDS as readonly string[]).includes(id)) throw new RegistryError("unknown_calculation", label);
    return Object.freeze({ kind: "calculation" as const, id: id as CalculationId });
  }
  throw new RegistryError("unknown_tool_kind", label);
}

export class ToolRegistry {
  private constructor(private readonly byId: ReadonlyMap<ToolId, ToolDef>) {}

  /**
   * Validates every tool and returns the registry, or throws a `RegistryError`.
   * `tools` is typed `ToolDef[]` for authors, and each entry is checked at run
   * time as if it were `unknown`, so a cast or a script cannot slip a third
   * kind through.
   */
  static define(tools: readonly ToolDef[], readableViews: ReadonlySet<string>): ToolRegistry {
    const byId = new Map<ToolId, ToolDef>();
    for (const raw of tools) {
      const tool = check(raw, readableViews);
      if (byId.has(tool.id)) throw new RegistryError("duplicate_tool_id", tool.id);
      byId.set(tool.id, tool);
    }
    return new ToolRegistry(byId);
  }

  /** Looks up by the registered id only; a model's string that is not one gets undefined. */
  get(id: string): ToolDef | undefined {
    return this.byId.get(id);
  }

  describe(): readonly { id: ToolId; kind: ToolDef["kind"] }[] {
    return [...this.byId.values()].map((tool) => ({ id: tool.id, kind: tool.kind }));
  }

  get size(): number {
    return this.byId.size;
  }
}
