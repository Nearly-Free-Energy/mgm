/**
 * The part of the `erpnext.mapping@1` ext the mapping form reads: the
 * books' lists, each with whether it is whole, whether they could be read,
 * and the organization's microgrids. The host has already parsed the ext
 * strictly against its schema (MappingExt in
 * src/lib/erpnext/surface/mapping-ext.ts, which a GUI package may not
 * import; the plugin registers it as the view's ext.zod, and the host parses
 * every model's ext against it), so this only checks what the form relies
 * on. A change to that schema is version 2, which this form does not read:
 * the kit's form is used then.
 */
import type { Json, ViewModel } from "@/lib/gui/contract";

export const MAPPING_EXT = "erpnext.mapping@1";

/** `kwh`: sold in kWh in units that take fractions; `whole`: sold in kWh in a unit that must be a whole number. */
export type Option = { name: string; label?: string; kwh?: boolean; whole?: boolean };
export type List = { options: Option[]; complete: boolean };
export const LIST_NAMES = [
  "receivableAccounts",
  "incomeAccounts",
  "taxAccounts",
  "items",
  "costCenters",
  "customerGroups",
  "territories",
] as const;
export type ListName = (typeof LIST_NAMES)[number];

export type MappingFormData = {
  /** Null when the lists were not read: every name is then typed. */
  lists: Record<ListName, List> | null;
  microgrids: { id: string; name: string }[];
};

const isObject = (v: Json | undefined): v is { [key: string]: Json } => typeof v === "object" && v !== null && !Array.isArray(v);

function readList(v: Json | undefined): List | null {
  if (!isObject(v) || !Array.isArray(v.options) || typeof v.complete !== "boolean") return null;
  const options: Option[] = [];
  for (const o of v.options) {
    if (!isObject(o) || typeof o.name !== "string") return null;
    options.push({
      name: o.name,
      ...(typeof o.label === "string" ? { label: o.label } : {}),
      ...(o.kwh === true ? { kwh: true } : {}),
      ...(o.whole === true ? { whole: true } : {}),
    });
  }
  return { options, complete: v.complete };
}

/** The form's data, or null when the model is not the mapping view at version 1. */
export function readMappingExt(model: ViewModel | null): MappingFormData | null {
  if (!model || model.kind !== "record" || model.ext?.schema !== MAPPING_EXT) return null;
  const d = model.ext.data;
  if (!isObject(d) || !Array.isArray(d.microgrids)) return null;
  const microgrids: MappingFormData["microgrids"] = [];
  for (const g of d.microgrids) {
    if (!isObject(g) || typeof g.id !== "string" || typeof g.name !== "string") return null;
    microgrids.push({ id: g.id, name: g.name });
  }
  if (d.lists === null) return { lists: null, microgrids };
  if (!isObject(d.lists)) return null;
  const lists = {} as Record<ListName, List>;
  for (const name of LIST_NAMES) {
    const list = readList(d.lists[name]);
    if (!list) return null;
    lists[name] = list;
  }
  return { lists, microgrids };
}
