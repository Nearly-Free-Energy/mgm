// Status maps — every domain status a chip or a GUI Value shows, with its
// label and tone, in ONE PLACE. <StatusChip> renders these, and the server's
// fmt.status serves them to GUIs. When the schema's status set evolves, only
// this file changes. Add new domain enums here, not inline.
//
// Plain data, safe to load in a browser: its only import is a type.

import type { Tone } from "./contract";

export type StatusEntry = { label: string; tone: Tone; dot?: boolean };

export const STATUS_MAPS = {
  // Billing line item payment status — maps the billing_line_item_payment_status
  // enum (migrations 00021 + 00027/00028) to tones for the manual mark-paid +
  // IPN Phase B UI (#124, #157).
  //
  // Tone rationale (per Designer §3 evaluation lens, existing token set):
  //   unpaid          → neutral  (resting state — no action taken yet)
  //   link_generated  → warning  (link out, awaiting payment — pending state)
  //   paid            → success  (money received — positive outcome)
  //   failed          → danger   (payment failed — attention required; dot marker)
  //   refunded        → neutral  (terminal, informational)
  billingLineItemPaymentStatus: {
    unpaid:         { label: "Unpaid",         tone: "neutral"                   },
    link_generated: { label: "Link sent",      tone: "warning", dot: true        },
    paid:           { label: "Paid",           tone: "success", dot: true        },
    failed:         { label: "Failed",         tone: "danger",  dot: true        },
    refunded:       { label: "Refunded",       tone: "neutral"                   },
  },
  // BC2 (#174) — billing_line_items.reading_source provenance chip.
  // Display-only: indicates whether a row's kWh values came from the edge
  // device feed (auto-generated) or from operator manual entry. Tones:
  //   edge   → success (the auto path "just works" — positive default)
  //   manual → neutral (Chip has no `info` tone — neutral is the resting
  //                     indicator for human-entered data; the entered-by
  //                     caption beneath communicates "who").
  billingLineItemReadingSource: {
    edge:   { label: "Edge",   tone: "success" },
    manual: { label: "Manual", tone: "neutral" },
  },
  // A period's audit history (billing.period-history): a bill regenerated
  // after its period closed, marked warning as the legacy history marked it.
  billingAuditEntry: {
    post_close_revision: { label: "Post-close revision", tone: "warning" },
  },
  // An online payment attempt's status (payments.bill-attempts) — mirrors
  // AttemptStatus in src/lib/payments/repository.ts and the CHECK on
  // payment_attempts.status. Failed and needs reconciliation carry a dot:
  // each asks a person to look.
  paymentAttempt: {
    pending:              { label: "Pending",               tone: "neutral"            },
    confirmation_pending: { label: "Awaiting confirmation", tone: "warning"            },
    verified:             { label: "Verified",              tone: "success"            },
    failed:               { label: "Failed",                tone: "danger",  dot: true },
    reversed:             { label: "Reversed",              tone: "warning"            },
    needs_reconciliation: { label: "Needs reconciliation",  tone: "warning", dot: true },
    resolved:             { label: "Resolved",              tone: "success"            },
  },
  // A community's online payment readiness (payments.payment-setup) —
  // mirrors the states of PaymentReadiness in src/lib/payments/repository.ts,
  // plus `unchecked`, the view's own state for a readiness that could not be
  // read. Not set up and not connected carry a dot: each asks a person to act.
  paymentReadiness: {
    ready:            { label: "Live",          tone: "success"            },
    sandbox:          { label: "Sandbox",       tone: "warning"            },
    disabled:         { label: "Off",           tone: "neutral"            },
    unconfigured:     { label: "Not set up",    tone: "warning", dot: true },
    connection_error: { label: "Not connected", tone: "danger",  dot: true },
    unchecked:        { label: "Not checked",   tone: "neutral"            },
  },
  // A merchant account's last test with Pesapal (Payment accounts page) —
  // the values the CHECK on payment_merchant_accounts.last_test_status allows
  // (00065_payments_capability.sql), plus `not_tested` for NULL and
  // `disabled` for a disabled account, which the page shows in its place. If
  // that CHECK's list changes, revisit. Each failure carries a dot: each asks
  // a person to fix the account.
  merchantAccountTest: {
    success:             { label: "Connected",                      tone: "success"            },
    auth_failed:         { label: "Keys refused",                   tone: "danger",  dot: true },
    unreachable:         { label: "Pesapal unreachable",            tone: "danger",  dot: true },
    register_ipn_failed: { label: "Notification URL not registered", tone: "warning", dot: true },
    error:               { label: "Test failed",                    tone: "danger",  dot: true },
    not_tested:          { label: "Not tested",                     tone: "neutral"            },
    disabled:            { label: "Disabled",                       tone: "neutral"            },
  },
  billingPeriod: {
    draft:  { label: "Draft",  tone: "warning", dot: true },
    closed: { label: "Closed", tone: "success", dot: true },
  },
  edge: {
    online:   { label: "Online",   tone: "success", dot: true },
    degraded: { label: "Degraded", tone: "warning", dot: true },
    offline:  { label: "Offline",  tone: "danger",  dot: true },
    stale:    { label: "Stale",    tone: "success", dot: true }, // pair with state="stale"
    unknown:  { label: "Unknown",  tone: "neutral", dot: true },
  },
  // Edge data-source classification — mirrors `edge_data_source` enum in AB #50.
  // Tones: accent for the default (openems); neutral for the non-OpenEMS hedge
  // sources (modbus_direct, mqtt, rest_api). No dot — this is a type label,
  // not a connectivity state.
  edgeSource: {
    openems:       { label: "OpenEMS",       tone: "accent" },
    modbus_direct: { label: "Modbus direct", tone: "neutral" },
    mqtt:          { label: "MQTT",          tone: "neutral" },
    rest_api:      { label: "REST API",      tone: "neutral" },
  },
  tenant: {
    active:   { label: "Active",   tone: "success", dot: true },
    inactive: { label: "Inactive", tone: "neutral", dot: true },
    disputed: { label: "Disputed", tone: "danger",  dot: true },
  },
  // PDF3 (#205) — tenant customer-type chip surfaced inside the
  // TenantTable's Tenant cell. Mirrors the `customer_type` column
  // (residential | commercial; PDF1a / 00033). `neutral` (resting; the
  // majority class) and `accent` (visually distinct; commercial) carry the
  // contrast.
  tenantCustomerType: {
    residential: { label: "Residential", tone: "neutral" },
    commercial:  { label: "Commercial",  tone: "accent"  },
  },
  // Canonical device-type chip — mirrors `device_type` enum in AB #50.
  // Tone rationale (per mock mgm-ia-v1.html § IA note line 1794):
  //   consumption_meter → warning (billable — draws Aaron's attention)
  //   grid_meter        → accent (the microgrid-level import/export feed)
  //   pv_meter          → success (generation)
  //   battery           → success (storage, charging tone)
  //   inverter          → accent (power conversion equipment)
  //   ev_charger        → accent (controllable load)
  //   other             → neutral (catchall)
  deviceType: {
    consumption_meter: { label: "Consumption meter", tone: "warning" },
    grid_meter:        { label: "Grid meter",        tone: "accent" },
    pv_meter:          { label: "PV meter",          tone: "success" },
    battery:           { label: "Battery",           tone: "success" },
    inverter:          { label: "Inverter",          tone: "accent" },
    ev_charger:        { label: "EV charger",        tone: "accent" },
    other:             { label: "Other",             tone: "neutral" },
  },
  // Tenant device role — mirrors `tenant_device_role` enum in AB schema.
  // Tone rationale:
  //   primary_consumption_meter → warning (the billable metering device; draws attention)
  //   secondary_meter           → neutral (supplementary measurement, non-primary)
  //   battery                   → success (storage asset)
  //   solar                     → success (generation asset)
  //   ev_charger                → accent (controllable load)
  //   other                     → neutral (catchall)
  tenantDeviceRole: {
    primary_consumption_meter: { label: "Primary meter", tone: "warning" },
    secondary_meter:           { label: "Secondary meter", tone: "neutral" },
    battery:                   { label: "Battery",         tone: "success" },
    solar:                     { label: "Solar",           tone: "success" },
    ev_charger:                { label: "EV charger",      tone: "accent" },
    other:                     { label: "Other",           tone: "neutral" },
  },
  // #158: per-tenant meter assignment status. The TenantTable cell
  // surfaces this so an entrepreneur can tell at a glance which tenants
  // require a manual usage entry each period vs. the metered/automated flow.
  //
  // Tone rationale:
  //   linked          → success (the OpenEMS reading flow is wired)
  //   not_configured  → warning (manual billing is an active state, not an
  //                     error — but it does need attention each period)
  meter: {
    linked:         { label: "Meter linked",   tone: "success", dot: true },
    not_configured: { label: "No meter",       tone: "warning", dot: true },
  },
  meterType: {
    // Lowercase keys (original)
    grid:        { label: "Grid",        tone: "accent" },
    consumption: { label: "Consumption", tone: "warning" },
    production:  { label: "Production",  tone: "success" },
    unknown:     { label: "Unknown",     tone: "neutral" },
    // Uppercase keys — openems types.ts:75 emits uppercase meter_type
    GRID:        { label: "Grid",        tone: "accent" },
    CONSUMPTION: { label: "Consumption", tone: "warning" },
    PRODUCTION:  { label: "Production",  tone: "success" },
    UNKNOWN:     { label: "Unknown",     tone: "neutral" },
  },
  // OpenEMS Backend per-microgrid health (#102, #215).
  //   healthy       — fail-open: ems_type set with no negative discover signal
  //                   (covers `success` at any age and any unrecognized/null status).
  //   failing       — last Discover ended in auth_failed / unreachable /
  //                   zero_edges / unknown_error.
  //   not_configured — ems_type IS NULL; no Discover has run. NO dot (chip
  //                   shouldn't imply any state, just absence).
  openemsBackendHealth: {
    healthy:        { label: "Healthy",       tone: "success", dot: true  },
    failing:        { label: "Failing",       tone: "danger",  dot: true  },
    not_configured: { label: "Not connected", tone: "neutral" /* no dot */ },
  },
  // A signal's severity on Today (org.today): the three values of
  // Signal.severity in src/lib/gui/contract.ts. Critical and needs attention
  // carry a dot: each asks a person to act. Information is neutral, as Chip
  // has no info tone.
  signalSeverity: {
    critical: { label: "Critical",        tone: "danger",  dot: true },
    warn:     { label: "Needs attention", tone: "warning", dot: true },
    info:     { label: "For information", tone: "neutral"            },
  },
  // An investigation's status (operations.investigations, operations.investigation):
  // the four values of `operation_status`. Running asks a person to finish
  // or cancel it, so it carries a dot, as a draft billing period does; a
  // failure carries one too, since each asks someone to look. Cancelled is a
  // choice, so it is neutral.
  investigationStatus: {
    running:   { label: "Running",   tone: "warning", dot: true },
    completed: { label: "Completed", tone: "success", dot: true },
    failed:    { label: "Failed",    tone: "danger",  dot: true },
    cancelled: { label: "Cancelled", tone: "neutral"            },
  },
  // Why a failed investigation ended: the codes of `operation_failure_code`
  // (evidence § 6). Codes that mean the day could not be kept or read are
  // warnings the person may fix by starting again; a refusal of the person is
  // a danger, and an expiry is only a record.
  investigationFailure: {
    access_refused:       { label: "Access refused",          tone: "danger"  },
    evidence_too_large:   { label: "Readings too large",      tone: "warning" },
    evidence_budget_full: { label: "Evidence allowance full", tone: "warning" },
    no_successful_read:   { label: "No successful read",      tone: "warning" },
    window_changed:       { label: "Time zone changed",       tone: "warning" },
    expired:              { label: "Expired",                 tone: "neutral" },
  },
  // What a completed investigation's result says (`site-day-result/1`
  // outcome, evidence § 5): an answer is good news, an answer that cannot
  // settle everything needs a look, and an escalation asks a person to act.
  investigationOutcome: {
    answered:         { label: "Answered",         tone: "success"            },
    evidence_limited: { label: "Evidence limited", tone: "warning"            },
    escalation:       { label: "Escalation",       tone: "danger",  dot: true },
  },
  // The assistant's run of an investigation (operations.investigation-run):
  // the values of `operation_agent_run_status`, where `expired` is also what a
  // reservation that never ended reads as once it is stale. A run in progress
  // or one that ended in an error asks a person to look, so each carries a
  // dot; a limit is a warning (the investigation is left to Continue); an end
  // that came from the investigation's own ending is only a record.
  assistantRun: {
    running:        { label: "Running",             tone: "warning", dot: true },
    completed:      { label: "Completed",           tone: "success", dot: true },
    stopped_budget: { label: "Stopped at a limit",  tone: "warning"            },
    stopped_cancel: { label: "Investigation ended", tone: "neutral"            },
    error:          { label: "Error",               tone: "danger",  dot: true },
    expired:        { label: "Expired",             tone: "neutral"            },
  },
  // A stored evidence record's outcome (`operation_evidence_outcome`): the
  // read that settles a day, or a refusal kept as the record of why not.
  evidenceOutcome: {
    read:    { label: "Read",    tone: "success" },
    refused: { label: "Refused", tone: "warning" },
  },
  // A person's own subscription to one notice topic on one channel
  // (notifying.subscriptions, #470): held, not held, or held for a topic
  // whose producing plugin is off for the organization, so nothing is sent
  // on it now (RFC #454 § 4.9).
  noticeSubscription: {
    subscribed:     { label: "Subscribed",     tone: "success", dot: true },
    not_subscribed: { label: "Not subscribed", tone: "neutral"            },
    paused:         { label: "Paused",         tone: "warning"            },
  },
  // A subscription's minimum severity, on the one ladder signals and notices
  // share (RFC #454 § 4.6; NOTICE_SEVERITIES in src/lib/notifying/topics.ts
  // and the CHECK on notifying_subscriptions.minimum_severity).
  noticeSeverity: {
    info:     { label: "Everything",            tone: "neutral" },
    warn:     { label: "Warnings and critical", tone: "warning" },
    critical: { label: "Critical only",         tone: "danger"  },
  },
  // A Monitoring incident's state (monitoring.incidents, monitoring.incident;
  // #473, RFC #454 § 4.3, § 4.9): open, ended because the site recovered,
  // or ended unchecked, when checking stopped (Monitoring turned off and on
  // again), so nobody saw it recover.
  monitoringIncident: {
    open:      { label: "Open",      tone: "danger",  dot: true },
    recovered: { label: "Recovered", tone: "success"            },
    unchecked: { label: "Unchecked", tone: "neutral"            },
  },
  // Whether Monitoring checks a condition on a microgrid (monitoring.rules,
  // #473, RFC #454 § 4.4): a stored rule on or off, or no rule stored, which
  // the scheduled check reads as on with the detector's defaults.
  monitoringRule: {
    on:      { label: "On",               tone: "success", dot: true },
    off:     { label: "Off",              tone: "neutral"            },
    default: { label: "On, with defaults", tone: "success"            },
    // A detector with no defaults and no rule (the battery detectors): off
    // until a site's levels are entered (RFC #454 § 4.4, MON 7 #474).
    unset:   { label: "Off: no levels entered", tone: "neutral"       },
  },
  // Operations day tile statuses: a grid cut, the battery at its discharge
  // floor, houses without power.
  siteDay: {
    cut:   { label: "Grid cuts",    tone: "warning" },
    floor: { label: "At the floor", tone: "warning" },
    dark:  { label: "Houses dark",  tone: "danger"  },
  },
  // A worker's pause on the workers view (org.workers, #462; RFC #398
  // § 4.8): a pause counts only while its end is ahead (`paused_until >
  // now()`); one whose end has passed shows as "Pause ended" until the
  // worker's next run, or a pause or resume, clears it (fn_worker_run_settle,
  // fn_worker_pause, fn_worker_resume; if another path comes to clear it,
  // revisit). A paused worker asks a person to resume it, so it carries a
  // dot. An organization job's worker may also end. "Active" says only that
  // no pause holds the worker; whether it is actually running is the
  // workerCheck below ("Not running").
  workerState: {
    active:       { label: "Active",      tone: "success"            },
    paused:       { label: "Paused",      tone: "warning", dot: true },
    pause_lapsed: { label: "Pause ended", tone: "neutral"            },
    ended:        { label: "Ended",       tone: "neutral"            },
  },
  // How a worker's newest recorded run ended (`mgm_worker_runs.outcome`).
  workerRun: {
    succeeded: { label: "Succeeded", tone: "success"            },
    failed:    { label: "Failed",    tone: "danger",  dot: true },
    skipped:   { label: "Skipped",   tone: "neutral"            },
  },
  // The most urgent of the workers view's flags on a worker (RFC #398
  // § 4.8, § 4.11): failed runs in a row at its job's limit, no recorded
  // run within three times its schedule's interval, or its oldest eligible
  // row more than a day old. Each asks a person to look.
  workerCheck: {
    ok:      { label: "OK",          tone: "success"            },
    failing: { label: "Failing",     tone: "danger",  dot: true },
    stopped: { label: "Not running", tone: "danger",  dot: true },
    behind:  { label: "Behind",      tone: "warning", dot: true },
  },
  // An ERPNext posting's status (erpnext.postings, RFC #494 § 6.3) — mirrors
  // PostingStatus in src/lib/erpnext/sync-repository.ts and the CHECK on
  // erpnext_postings.status (20261215100000). Needs attention and failed
  // carry a dot: each asks a person to look, and each offers Retry now.
  erpnextPosting: {
    pending: { label: "Waiting",          tone: "neutral"            },
    held:    { label: "Held",             tone: "warning"            },
    drafted: { label: "Draft in ERPNext", tone: "success"            },
    posted:  { label: "Recorded",         tone: "success", dot: true },
    blocked: { label: "Needs attention",  tone: "danger",  dot: true },
    failed:  { label: "Failed",           tone: "danger",  dot: true },
    skipped: { label: "Skipped",          tone: "neutral"            },
  },
  // Whether the organization's ERPNext connection, as it stands, passed its
  // test (erpnext.setup): only a verified connection is sent anything.
  erpnextConnection: {
    verified:   { label: "Tested",     tone: "success", dot: true },
    unverified: { label: "Test not passed", tone: "warning"       },
    not_saved:  { label: "Not saved",  tone: "neutral"            },
  },
  // What MGM records in the books, per kind (erpnext.setup): customers off
  // or on, invoices off or as drafts.
  erpnextMode: {
    off:   { label: "Off",    tone: "neutral"            },
    on:    { label: "On",     tone: "success", dot: true },
    draft: { label: "Drafts", tone: "success", dot: true },
  },
  // Whether the account mapping is saved (erpnext.setup); nothing is
  // recorded without one (ADR-012 D3).
  erpnextMapping: {
    saved:     { label: "Saved",     tone: "success" },
    not_saved: { label: "Not saved", tone: "warning" },
  },
  // A site check result's status (RFC #525, ADR-013 decision 5), as
  // check_results_status_known lists them (20261221100000). Fails and
  // clarify carry a dot: each asks a person to act before the run can be
  // signed. If that CHECK's list changes, revisit.
  siteCheckResult: {
    open:           { label: "Open",           tone: "neutral"            },
    meets:          { label: "Meets",          tone: "success"            },
    fails:          { label: "Fails",          tone: "danger",  dot: true },
    clarify:        { label: "Clarify",        tone: "warning", dot: true },
    not_applicable: { label: "Not applicable", tone: "neutral"            },
    monitoring:     { label: "Monitoring",     tone: "warning"            },
  },
  // A site check run's state (check_runs_status_known, 20261221100000).
  siteCheckRun: {
    in_progress: { label: "In progress", tone: "warning" },
    submitted:   { label: "Submitted",   tone: "success" },
  },
} as const satisfies Record<string, Record<string, StatusEntry>>;

export type StatusKind = keyof typeof STATUS_MAPS;

/** The entry for `status` in map `kind`, or undefined when either is unknown. */
export function statusEntry(kind: StatusKind, status: string): StatusEntry | undefined {
  if (!Object.hasOwn(STATUS_MAPS, kind)) return undefined;
  const map: Readonly<Record<string, StatusEntry>> = STATUS_MAPS[kind];
  return Object.hasOwn(map, status) ? map[status] : undefined;
}
