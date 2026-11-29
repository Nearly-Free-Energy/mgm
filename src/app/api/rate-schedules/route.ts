import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { gateRoute } from "@/lib/runtime/gate";
import { CreateRateScheduleBody } from "@/lib/billing/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";
import { sameSchedule } from "@/lib/billing/rate-schedules";
import type { TierConfig } from "@/lib/types/domain";

/**
 * POST /api/rate-schedules
 *
 * Creates a new rate schedule for a microgrid.
 *
 * Request body:
 * {
 *   microgrid_id: string;    // UUID
 *   tiers: TierConfig[];     // at least one tier, contiguous
 *   service_charge: number;  // >= 0
 *   tax_rate: number;        // [0, 1]
 * }
 *
 * Parsed with `CreateRateScheduleBody` (`@/lib/billing/schemas`), as the
 * `billing.create-rate-schedule` action: unknown top-level keys are
 * refused, and so is any key of a tier but label, min_kwh, max_kwh and
 * rate_per_kwh. The body is checked before the plugin gate, so a malformed
 * body answers 400 whatever the caller's access.
 *
 * When the microgrid's newest version already has exactly these figures
 * (sameSchedule, `@/lib/billing/rate-schedules`), nothing is stored and that
 * version is answered, so an identical second send writes nothing. Two
 * sends at the same moment may both store.
 *
 * RLS: rate_schedules FOR ALL policy (00002_rls.sql:161) enforces microgrid access
 * via user_can_access_microgrid(). No additional handler-side check needed.
 *
 * Returns the inserted RateSchedule row, or the newest one it matched, on success (200).
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const parsed = await parseJsonBody(request, CreateRateScheduleBody);
  if (!parsed.ok) return parsed.response;
  const { microgrid_id, service_charge, tax_rate } = parsed.data;
  // CreateRateScheduleBody has checked each tier's numbers and contiguity.
  const tiers = parsed.data.tiers as TierConfig[];

  const supabase = await createClient();

  // Release 3 (issue #5): tariff writes fail closed while billing is disabled.
  const gate = await gateRoute(supabase, {
    plugin: "billing",
    target: { kind: "microgrid", id: microgrid_id },
    method: "POST",
  });
  if (gate) return gate;

  // RLS shows the newest version only to a caller who may write one; to
  // anyone else this finds nothing, and the insert below refuses them.
  const { data: newest, error: newestError } = await supabase
    .from("rate_schedules")
    .select("*")
    .eq("microgrid_id", microgrid_id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (newestError) {
    return NextResponse.json({ error: "Could not load rate schedule" }, { status: 503 });
  }
  if (newest && sameSchedule(newest, parsed.data)) {
    return NextResponse.json(newest, { status: 200 });
  }

  const { data, error } = await supabase
    .from("rate_schedules")
    .insert({
      microgrid_id,
      tiers,
      service_charge,
      tax_rate,
    })
    .select("*")
    .single();

  if (error) {
    if (error.code === "42501" || error.message.includes("row-level security")) {
      return NextResponse.json(
        { error: "Not authorized to create a rate schedule for this microgrid" },
        { status: 403 }
      );
    }
    return NextResponse.json(
      { error: `Failed to create rate schedule: ${error.message}` },
      { status: 500 }
    );
  }

  return NextResponse.json(data, { status: 200 });
}
