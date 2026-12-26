/**
 * What the assisted step's reads return to the harness (#133 A3-8; ADR-009
 * decision 3): the investigation view's answer, cut into the rows
 * `investigate_stored` takes.
 *
 * The harness's reader (`hostReadPort`, src/lib/gui/host/server/harness-read.ts)
 * is generic over the view and returns the view whole by default. This is the
 * projection it is given for the one view the harness reads,
 * `operations.investigation`: the ext's stored records, each rebuilt into its
 * `site-day-evidence/1` snapshot by `snapshotFromRows` (A3-6a, the exact
 * inverse of the ext), as one `evidence_record` row under its evidence id,
 * every row carrying the number of records the investigation holds.
 *
 * Nothing is dropped silently. A record that cannot be rebuilt (an
 * unreadable one, one cut for size, one whose rows do not map) gives no row
 * and is still counted in `records`, so `investigate_stored` refuses the run
 * as a partial input (`calculations.ts`) instead of answering from fewer
 * records than the investigation holds. An answer that is not the ext of
 * `operations.investigation@1`, or whose ext does not parse, gives no rows at
 * all, which that tool refuses the same way.
 *
 * It sees only what `readForAssistant` returned, already parsed and copied
 * through JSON, so it cannot add a record, a tenant or any value the read
 * withheld. Pure: no clock, no I/O, no server-only import.
 *
 * If the ext changes (`operations.investigation@2`), the schema id check here
 * refuses the new one, and this changes with `snapshotFromRows`. If
 * `calculations.ts` takes another row shape, change both.
 */
import { EVIDENCE_RECORD_ROW } from "@/lib/assistant/harness/calculations";
import type { JsonValue, ReadRow } from "@/lib/assistant/harness/ports";
import type { ViewProjection } from "@/lib/gui/host/server/harness-read";
import { INVESTIGATION_EXT_SCHEMA, InvestigationExt } from "./surface/investigation-ext";
import { snapshotFromRows } from "./surface/investigation-inverse";

const NOTHING = { rows: [], evidenceIds: [] } as const;

export const investigationProjection: ViewProjection = (view) => {
  const ext = view.model.ext;
  if (!ext || ext.schema !== INVESTIGATION_EXT_SCHEMA) return NOTHING;
  const parsed = InvestigationExt.safeParse(ext.data);
  if (!parsed.success) return NOTHING;

  const { records } = parsed.data;
  const rows: ReadRow[] = [];
  const evidenceIds: string[] = [];
  for (const record of records) {
    if (record.state !== "stored") continue;
    const rebuilt = snapshotFromRows(record);
    if (!rebuilt.ok) continue;
    rows.push({
      kind: EVIDENCE_RECORD_ROW,
      evidence: record.evidence,
      snapshot: rebuilt.snapshot as unknown as JsonValue,
      records: records.length,
    });
    evidenceIds.push(record.evidence);
  }
  return { rows, evidenceIds };
};
