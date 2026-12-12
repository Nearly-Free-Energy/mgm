import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { composeMonitoring } from "@/lib/monitoring/compose";
import {
  INVALID_MICROGRID,
  MICROGRID_NOT_FOUND,
  MICROGRID_UNAVAILABLE,
  UNAUTHENTICATED,
  failureAnswer,
  fieldAnswer,
  ruleSetAnswer,
  type RouteAnswer,
} from "@/lib/monitoring/responses";
import { SetRuleBody, ruleInputOf } from "@/lib/monitoring/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const reply = (answer: RouteAnswer) => NextResponse.json(answer.body, { status: answer.status });

/**
 * PUT /api/microgrids/[id]/monitoring/rules — set one detector's rule for
 * the microgrid, as `monitoring.set-rule` (MON 6, #473; RFC #454 § 4.4,
 * § 7.1).
 *
 * The body is SetRuleBody (`@/lib/monitoring/schemas`):
 * `{ detector, enabled, confirmations, quiet_minutes, ... }` with each
 * detector's own fields: the grid outage's `floor_v` and `restore_v`;
 * battery charge's `reserve_pct`, `cutoff_pct`, `margin_pct` and
 * `warn_levels` (rows of `{ level_pct }`, which may be left out for none).
 * A detector's own fields are required for it and refused for the others
 * (400 `monitoring_params_invalid`, with `field`). A body of another shape
 * answers 400 `invalid_body`.
 *
 * The microgrid's organization is read with the caller's own client, then
 * composeMonitoring checks the session, the caller's access to that
 * organization and Monitoring's gate (401, 403, 409 `monitoring_disabled`,
 * 503). The capability holds the settings to the detector's own check and
 * re-reads the plugin state, and fn_monitoring_set_rule, with the caller's
 * own client, checks access, the plugin, the detector and the settings again
 * and records the caller as who changed the rule.
 *
 * A second identical send changes nothing (20261212180000), so the action
 * declares repeat "safe".
 *
 * Response: 200 `{ detector, enabled, updated_at, message }`, or
 * `{ error, code, field? }`.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: microgridId } = await params;
  if (!UUID_RE.test(microgridId)) return reply(INVALID_MICROGRID);
  const parsed = await parseJsonBody(request, SetRuleBody);
  if (!parsed.ok) return parsed.response;
  const input = ruleInputOf(parsed.data);
  if (!input.ok) return reply(fieldAnswer(input.problem));

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return reply(UNAUTHENTICATED);
  const { data: microgrid, error } = await supabase
    .from("microgrids")
    .select("id, communities!inner(org_id)")
    .eq("id", microgridId)
    .maybeSingle<{ id: string; communities: { org_id: string } }>();
  if (error) return reply(MICROGRID_UNAVAILABLE);
  if (!microgrid) return reply(MICROGRID_NOT_FOUND);

  const composed = await composeMonitoring({ supabase, organizationId: microgrid.communities.org_id });
  if (!composed.ok) return reply(failureAnswer(composed));
  try {
    const set = await composed.data.monitoring.setRule(microgrid.id, input.input);
    return reply(set.ok ? ruleSetAnswer(set.data) : failureAnswer(set));
  } finally {
    await composed.data.dispose();
  }
}
