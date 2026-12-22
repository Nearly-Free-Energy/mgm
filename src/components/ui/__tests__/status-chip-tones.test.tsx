// Pins the Chip tone and dot of every status in STATUS_MAPS, so an edit to a
// tone there shows up here as well as in every GUI that fmt.status serves.
// Each entry is "status=chipTone", with "*" when the chip shows a dot.

import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { StatusChip } from "../status-chip";
import { STATUS_MAPS, type StatusKind } from "@/lib/gui/status-maps";

const EXPECTED: Record<StatusKind, string> = {
  billingLineItemPaymentStatus: "unpaid=neutral link_generated=warn* paid=success* failed=alert* refunded=neutral",
  billingLineItemReadingSource: "edge=success manual=neutral",
  billingAuditEntry: "post_close_revision=warn",
  billingPeriod: "draft=warn* closed=success*",
  paymentAttempt:
    "pending=neutral confirmation_pending=warn verified=success failed=alert* reversed=warn needs_reconciliation=warn* resolved=success",
  paymentReadiness: "ready=success sandbox=warn disabled=neutral unconfigured=warn* connection_error=alert* unchecked=neutral",
  merchantAccountTest:
    "success=success auth_failed=alert* unreachable=alert* register_ipn_failed=warn* error=alert* not_tested=neutral disabled=neutral",
  edge: "online=success* degraded=warn* offline=alert* stale=success* unknown=neutral*",
  edgeSource: "openems=brand modbus_direct=neutral mqtt=neutral rest_api=neutral",
  tenant: "active=success* inactive=neutral* disputed=alert*",
  tenantCustomerType: "residential=neutral commercial=brand",
  deviceType:
    "consumption_meter=warn grid_meter=brand pv_meter=success battery=success inverter=brand ev_charger=brand other=neutral",
  tenantDeviceRole:
    "primary_consumption_meter=warn secondary_meter=neutral battery=success solar=success ev_charger=brand other=neutral",
  meter: "linked=success* not_configured=warn*",
  meterType:
    "grid=brand consumption=warn production=success unknown=neutral GRID=brand CONSUMPTION=warn PRODUCTION=success UNKNOWN=neutral",
  openemsBackendHealth: "healthy=success* failing=alert* not_configured=neutral",
  signalSeverity: "critical=alert* warn=warn* info=neutral",
  siteDay: "cut=warn floor=warn dark=alert",
  noticeSubscription: "subscribed=success* not_subscribed=neutral paused=warn",
  noticeSeverity: "info=neutral warn=warn critical=alert",
  monitoringIncident: "open=alert* recovered=success unchecked=neutral",
  monitoringRule: "on=success* off=neutral default=success unset=neutral",
  investigationStatus: "running=warn* completed=success* failed=alert* cancelled=neutral",
  investigationFailure:
    "access_refused=alert evidence_too_large=warn evidence_budget_full=warn no_successful_read=warn window_changed=warn expired=neutral",
  investigationOutcome: "answered=success evidence_limited=warn escalation=alert*",
  evidenceOutcome: "read=success refused=warn",
  assistantRun: "running=warn* completed=success* stopped_budget=warn stopped_cancel=neutral error=alert* expired=neutral",
  workerState: "active=success paused=warn* pause_lapsed=neutral ended=neutral",
  workerRun: "succeeded=success failed=alert* skipped=neutral",
  workerCheck: "ok=success failing=alert* stopped=alert* behind=warn*",
  erpnextPosting: "pending=neutral held=warn drafted=success posted=success* blocked=alert* failed=alert* skipped=neutral",
  erpnextConnection: "verified=success* unverified=warn not_saved=neutral",
  erpnextMode: "off=neutral on=success* draft=success*",
  erpnextMapping: "saved=success not_saved=warn",
  siteCheckResult: "open=neutral meets=success fails=alert* clarify=warn* not_applicable=neutral monitoring=warn",
  siteCheckRun: "in_progress=warn submitted=success",
};

const CHIP_BG: Record<string, string> = {
  neutral: "bg-muted",
  success: "bg-success-muted",
  warn: "bg-warning-muted",
  alert: "bg-destructive-muted",
  brand: "bg-accent",
};

const ROWS = Object.entries(EXPECTED).flatMap(([kind, list]) =>
  list.split(" ").map((entry) => {
    // A trailing "*" marks a status whose chip shows a dot.
    const dot = entry.endsWith("*");
    const [status, tone] = (dot ? entry.slice(0, -1) : entry).split("=");
    return [kind as StatusKind, status, tone, dot] as const;
  }),
);

describe("StatusChip tones for every status in STATUS_MAPS", () => {
  it("lists exactly the statuses in STATUS_MAPS", () => {
    const actual = Object.entries(STATUS_MAPS).flatMap(([kind, map]) => Object.keys(map).map((s) => `${kind}.${s}`));
    expect(ROWS.map(([kind, status]) => `${kind}.${status}`).sort()).toEqual(actual.sort());
  });

  it.each(ROWS)("%s %s renders the %s tone, dot %s", (kind, status, tone, dot) => {
    const { container } = render(<StatusChip kind={kind} status={status} />);
    const chip = container.firstElementChild as HTMLElement;
    expect(chip.classList.contains(CHIP_BG[tone])).toBe(true);
    expect(chip.querySelector('[aria-hidden="true"]') !== null).toBe(dot);
  });
});
