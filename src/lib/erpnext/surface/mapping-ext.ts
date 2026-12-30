/**
 * The `erpnext.mapping@1` ext: what the mapping page's bespoke form
 * (src/gui/gridtop/forms/erpnext-mapping) picks from. The books' lists, read
 * live (listBookOptions, ../book-options.ts), each with whether it is whole,
 * or the closed code the read failed with; and the organization's
 * microgrids, so a cost centre is picked per microgrid by name rather than
 * typed against an id. Strict objects all the way down, as the contract
 * asks (ViewDefBase.ext). A change to its shape is a new version, and the
 * form reads only the versions it lists.
 *
 * Client-safe: its only runtime imports are zod and the closed lists.
 */
import { z } from "zod";
import { BOOK_LISTS } from "../book-options";
import { ERPNEXT_ERROR_MESSAGES, type ErpnextErrorCode } from "../errors";

export const MAPPING_EXT_SCHEMA = "erpnext.mapping@1" as const;

/** The most options a list carries, as listBookOptions reads at most 500 of each. */
export const MAPPING_EXT_OPTIONS_MAX = 500;
/** The longest name or label carried: a name in the books is at most 140 characters. */
export const MAPPING_EXT_TEXT_MAX = 140;

const text = z.string().min(1).max(MAPPING_EXT_TEXT_MAX);

const MappingExtOption = z.strictObject({
  name: text,
  label: text.optional(),
  currency: text.optional(),
  uom: text.optional(),
  /** An item sold in kWh in units that take fractions: one an energy or tier item may be with quantity lines. */
  kwh: z.boolean().optional(),
  /**
   * An item sold in kWh that a quantity line cannot use, since a unit it is
   * sold or stocked in must be a whole number (the check's `whole_unit`).
   */
  whole: z.boolean().optional(),
});

const MappingExtList = z.strictObject({
  options: z.array(MappingExtOption).max(MAPPING_EXT_OPTIONS_MAX),
  complete: z.boolean(),
});

const ERROR_CODES = Object.keys(ERPNEXT_ERROR_MESSAGES) as [ErpnextErrorCode, ...ErpnextErrorCode[]];

export const MappingExt = z.strictObject({
  read: z.strictObject({
    state: z.enum(["read", "failed", "not_connected"]),
    error: z.enum(ERROR_CODES).nullable(),
  }),
  lists: z
    .strictObject(Object.fromEntries(BOOK_LISTS.map((list) => [list, MappingExtList])) as Record<(typeof BOOK_LISTS)[number], typeof MappingExtList>)
    .nullable(),
  microgrids: z.array(z.strictObject({ id: z.guid(), name: z.string().min(1).max(200) })).max(500),
});

export type MappingExtData = z.infer<typeof MappingExt>;
export type MappingExtOptionData = z.infer<typeof MappingExtOption>;
