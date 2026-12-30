import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  composeMetering,
  type MeteringResult,
} from "@/lib/metering/compose";

function mapError(error: Extract<MeteringResult<never>, { ok: false }>) {
  const { ok, status, ...body } = error;
  void ok;
  return NextResponse.json(body, { status });
}

/**
 * POST /api/metering/readings — per-meter consumption for a date range.
 *
 * Released metering reads route through the metering Cordis capability.
 * Callers cannot choose a provider: the capability reads the microgrid's
 * own, as billing and the site day select it (`meteringProviders.select`).
 * That is OpenEMS, or, while MGM_METERING_FIXTURES is on, the `synthetic`
 * provider for a microgrid whose edges are all `SYNTHETIC-EDGE-` (ADR-005),
 * which answers only for the demonstration meters and refuses any other
 * (400). Each row carries its source and read timestamp, and `synthetic`
 * when the figure was generated; unavailable registers stay null, never
 * zero-filled.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const microgridId =
    typeof body.microgrid_id === "string" ? body.microgrid_id : "";
  const supabase = await createClient();
  const { data: microgrid } = await supabase
    .from("microgrids")
    .select("id, communities!inner(org_id)")
    .eq("id", microgridId)
    .maybeSingle<{ id: string; communities: { org_id: string } }>();
  if (!microgrid) {
    return NextResponse.json(
      { error: "Microgrid not found." },
      { status: 404 }
    );
  }

  const composed = await composeMetering({
    supabase,
    organizationId: microgrid.communities.org_id,
  });
  if (!composed.ok) return mapError(composed);

  try {
    const result = await composed.data.metering.getConsumption({
      microgrid_id: microgridId,
      device_ids: body.device_ids,
      tenant_ids: body.tenant_ids,
      start_date: body.start_date,
      end_date: body.end_date,
      timezone: body.timezone,
    });
    if (!result.ok) return mapError(result);
    return NextResponse.json({ readings: result.data }, { status: 200 });
  } finally {
    await composed.data.dispose();
  }
}
