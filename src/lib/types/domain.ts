/**
 * domain.ts — flat type aliases over the generated Supabase schema.
 *
 * Import from "@/lib/types/domain" — never import database.gen.ts directly in
 * application code. This alias layer decouples product code from the Supabase
 * codegen output and makes renames a single-file change.
 *
 * Run `npm run db:types` after every schema change to regenerate database.gen.ts,
 * then update this file if any table/column/enum names changed.
 */
import { Constants } from "./database.gen";
import type { Database } from "./database.gen";

// ── Tables ────────────────────────────────────────────────────────────────────

export type Organization = Database["public"]["Tables"]["organizations"]["Row"];
export type Community = Database["public"]["Tables"]["communities"]["Row"];
export type Microgrid = Database["public"]["Tables"]["microgrids"]["Row"];
export type Edge = Database["public"]["Tables"]["edges"]["Row"];
export type Device = Database["public"]["Tables"]["devices"]["Row"];
export type Tenant = Database["public"]["Tables"]["tenants"]["Row"];
export type TenantDevice =
  Database["public"]["Tables"]["tenant_devices"]["Row"];
/** rate_schedules row with JSONB `tiers` narrowed to TierConfig[]. */
export type RateSchedule = Omit<
  Database["public"]["Tables"]["rate_schedules"]["Row"],
  "tiers"
> & { tiers: TierConfig[] };

export type BillingPeriod =
  Database["public"]["Tables"]["billing_periods"]["Row"];

/**
 * grid_tariffs row with JSONB `bands` narrowed to GridTariffBand[]. Rows
 * written since migration 20261115110000 hold bands that pass
 * validateGridTariffBands (trigger `trg_grid_tariffs_check_bands`); an older
 * row may not, so readers still validate.
 */
export type GridTariff = Omit<
  Database["public"]["Tables"]["grid_tariffs"]["Row"],
  "bands"
> & { bands: GridTariffBand[] };
export type MicrogridSavingsSettings =
  Database["public"]["Tables"]["microgrid_savings_settings"]["Row"];

/** billing_line_items row with JSONB `tier_breakdown` narrowed to TierBreakdown[]. */
export type BillingLineItem = Omit<
  Database["public"]["Tables"]["billing_line_items"]["Row"],
  "tier_breakdown"
> & { tier_breakdown: TierBreakdown[] };
export type UserRoleRecord = Database["public"]["Tables"]["user_roles"]["Row"];
export type UserProfile = Database["public"]["Tables"]["user_profiles"]["Row"];
export type MgmPlugin = Database["public"]["Tables"]["mgm_plugins"]["Row"];
export type MgmPluginAuditLog =
  Database["public"]["Tables"]["mgm_plugin_audit_log"]["Row"];
/**
 * An investigation of one microgrid's finished day (migration 20261126190000;
 * docs/investigation-evidence.md § 3). Written only by the fn_operation_*
 * functions.
 */
export type Operation = Database["public"]["Tables"]["operations"]["Row"];
/** One captured read of an operation's day: a site-day-evidence/1 snapshot. Immutable. */
export type OperationEvidence =
  Database["public"]["Tables"]["operation_evidence"]["Row"];
/** The closed-column record of one assisted run of an operation (migration 20261130120000). */
export type OperationAgentRun =
  Database["public"]["Tables"]["operation_agent_runs"]["Row"];
/**
 * An organization's connection to its books in ERPNext (migration
 * 20261214100000; RFC #494 § 3.1). Read by staff of the organization;
 * written only by fn_erpnext_save_connection, fn_erpnext_save_selection and
 * fn_erpnext_connection_verified. The API secret is not in it.
 */
export type ErpnextConnectionRow =
  Database["public"]["Tables"]["erpnext_connections"]["Row"];
/**
 * An organization's ERPNext account mapping (migration 20261214120000; RFC
 * #494 § 7): the names, in its own books, of the accounts and items a
 * bill's parts go to. Read by staff of the organization; written only by
 * fn_erpnext_save_mapping. Its cost centres and tier items are the two rows
 * below.
 */
export type ErpnextMappingRow =
  Database["public"]["Tables"]["erpnext_mappings"]["Row"];
/** The cost centre of one microgrid in an organization's ERPNext mapping. */
export type ErpnextMappingCostCenterRow =
  Database["public"]["Tables"]["erpnext_mapping_cost_centers"]["Row"];
/** The item of one tier, by its position in the tariff, in an organization's ERPNext mapping. */
export type ErpnextMappingTierItemRow =
  Database["public"]["Tables"]["erpnext_mapping_tier_items"]["Row"];
/**
 * One document MGM owes an organization's books (migrations 20261214100000
 * and 20261215100000; RFC #494 § 5.3): a customer for a tenant or a sales
 * invoice for a bill, with its status and closed code. Read by staff of the
 * organization; written only by the erpnext-sync job's functions.
 */
export type ErpnextPostingRow =
  Database["public"]["Tables"]["erpnext_postings"]["Row"];
/**
 * How the erpnext-sync job last went for an organization (migration
 * 20261215100000). Read by staff of the organization; written only by the
 * job's functions.
 */
export type ErpnextSyncStateRow =
  Database["public"]["Tables"]["erpnext_sync_state"]["Row"];
/**
 * One version of an organization's ERPNext mapping, append-only, with the
 * whole mapping as it then read (fn_erpnext_mapping_snapshot). Written only
 * by fn_erpnext_save_mapping and the trigger on a microgrid's deletion.
 */
export type ErpnextMappingHistoryRow =
  Database["public"]["Tables"]["erpnext_mapping_history"]["Row"];
/**
 * A person's own subscription to one notice topic of an organization
 * (migration 20261208150000; RFC #454 § 4.5). Written only by
 * fn_notifying_subscribe and fn_notifying_unsubscribe.
 */
export type NotifyingSubscription =
  Database["public"]["Tables"]["notifying_subscriptions"]["Row"];
/** A row of fn_notifying_health: one topic's subscriber, pending and failed counts and times; `oldest_pending_at` is set only for a delivery due for more than ten minutes (20261209130000 header item 12). */
export type NotifyingHealthRow =
  Database["public"]["Functions"]["fn_notifying_health"]["Returns"][number];
/** A row of fn_notifying_source_counts: one event's notices and their deliveries by status. */
export type NotifyingSourceCountsRow =
  Database["public"]["Functions"]["fn_notifying_source_counts"]["Returns"][number];
/**
 * A row of fn_notifying_test_send (migration 20261209120000): one channel the
 * caller is reached on, their own address there, and today's test sends.
 */
export type NotifyingTestSendRow =
  Database["public"]["Functions"]["fn_notifying_test_send"]["Returns"][number];
/**
 * One detector's rule for one microgrid (migration 20261209110000; RFC #454
 * § 4.4). Written only by fn_monitoring_set_rule.
 */
export type MonitoringRule =
  Database["public"]["Tables"]["monitoring_rules"]["Row"];
/**
 * One condition a detector confirmed on a microgrid (migration
 * 20261209110000; RFC #454 § 4.3). Written only by Monitoring's worker
 * functions (MON 5).
 */
export type MonitoringIncident =
  Database["public"]["Tables"]["monitoring_incidents"]["Row"];
/** A row of fn_monitoring_health: one microgrid's last evaluation and attempt, times only. */
export type MonitoringHealthRow =
  Database["public"]["Functions"]["fn_monitoring_health"]["Returns"][number];
/**
 * A row of fn_monitoring_coverage (migration 20261213100000): what one
 * detector has read on a microgrid since Monitoring was last turned on,
 * counts and times only. Codegen types a function's returned columns as
 * never null, but both times are NULL when nothing qualifies (no reading
 * since, or none usable), so they are typed nullable here; if codegen
 * comes to type them so, this override is a no-op.
 */
export type MonitoringCoverageRow = Omit<
  Database["public"]["Functions"]["fn_monitoring_coverage"]["Returns"][number],
  "last_reading_at" | "last_usable_at"
> & { last_reading_at: string | null; last_usable_at: string | null };

/**
 * A row from the `fn_list_visible_users` RPC — the joined return shape over
 * auth.users × user_profiles × user_roles. Defined in migration 00046
 * (replaces the prior `user_directory` VIEW for #269 to clear two CRITICAL
 * Supabase linter ERRORs: `auth_users_exposed` + `security_definer_view`).
 *
 * The RPC is SECURITY DEFINER and enforces visibility via the
 * `user_can_see_user_profile(user_id)` helper (same predicate the old view
 * used in its WHERE clause).
 *
 * We explicitly NULL-widen every column here. The Supabase codegen does not
 * carry column nullability through function return-types (the underlying
 * pg_type metadata only marks columns NOT NULL when the function declares
 * STRICT or the column has a default — neither applies to TABLE-returning
 * SECURITY DEFINER functions). At runtime every column EXCEPT `user_id`
 * may be NULL because the joins are LEFT JOINs onto user_profiles and
 * user_roles: a user with no profile or no role row surfaces with NULL
 * columns, identical to the prior view's Row shape.
 */
type RawFnListVisibleUsersRow =
  Database["public"]["Functions"]["fn_list_visible_users"]["Returns"][number];

export type UserVisibleRow = {
  [K in keyof RawFnListVisibleUsersRow]: RawFnListVisibleUsersRow[K] | null;
};

// ── Views ─────────────────────────────────────────────────────────────────────

/** Row from the microgrid_recent_activity VIEW (migration 00011). */
export type MicrogridRecentActivityRow =
  Database["public"]["Views"]["microgrid_recent_activity"]["Row"];

// ── Enum runtime values ───────────────────────────────────────────────────────

/** Runtime tuple of all valid microgrid_ems_type enum values (Postgres enum order). */
export const MICROGRID_EMS_TYPE_VALUES = Constants.public.Enums.microgrid_ems_type;

/** Runtime tuple of all valid device_type enum values (Postgres enum order). */
export const DEVICE_TYPE_VALUES = Constants.public.Enums.device_type;

/** Operation failure codes (Postgres enum order). Only ever added (investigation-evidence.md § 6). */
export const OPERATION_FAILURE_CODE_VALUES = Constants.public.Enums.operation_failure_code;

// ── Enums (literal-union types) ───────────────────────────────────────────────

export type UserRole = Database["public"]["Enums"]["user_role"];
export type RoleScopeType = Database["public"]["Enums"]["role_scope_type"];
/**
 * Microgrid-level OpenEMS backend type. Introduced in #101 when OpenEMS became
 * the only supported edge-data source; the former `edge_data_source` enum
 * (openems / modbus_direct / mqtt / rest_api) was dropped.
 */
export type MicrogridEmsType = Database["public"]["Enums"]["microgrid_ems_type"];
export type DeviceType = Database["public"]["Enums"]["device_type"];
export type TenantDeviceRole =
  Database["public"]["Enums"]["tenant_device_role"];
export type BillingPeriodStatus =
  Database["public"]["Enums"]["billing_period_status"];

/** Payment status for a single billing_line_items row. Mirrors the
 *  `billing_line_item_payment_status` Postgres enum (migration 00021).
 *  Keep in sync with `src/lib/payments/state.ts` PaymentStatus type. */
export type BillingLineItemPaymentStatus =
  Database["public"]["Enums"]["billing_line_item_payment_status"];

/** Provenance of a billing_line_items row's reading. Mirrors the
 *  `billing_line_item_reading_source` Postgres enum (migration 00029, BC1). */
export type ReadingSource =
  Database["public"]["Enums"]["billing_line_item_reading_source"];

export type OperationStatus = Database["public"]["Enums"]["operation_status"];
export type OperationFailureCode =
  Database["public"]["Enums"]["operation_failure_code"];
export type OperationWindowZone =
  Database["public"]["Enums"]["operation_window_zone"];
export type OperationEvidenceOutcome =
  Database["public"]["Enums"]["operation_evidence_outcome"];
export type OperationAgentRunStatus =
  Database["public"]["Enums"]["operation_agent_run_status"];
/** What fn_operation_capture did (migration 20261126200000, header item 3). */
export type OperationCaptureDisposition =
  Database["public"]["Enums"]["operation_capture_disposition"];
/** The answer of fn_operation_capture; the record's columns are null when the operation failed with no record. */
export type OperationCaptureResult =
  Database["public"]["CompositeTypes"]["operation_capture_result"];

// ── Shared helper types ───────────────────────────────────────────────────────

/** Tier config embedded in rate_schedules.tiers JSONB. */
export type TierConfig = {
  label: string;
  min_kwh: number;
  max_kwh: number | null;
  rate_per_kwh: number;
};

/**
 * One time-of-use band embedded in grid_tariffs.bands JSONB: the rate per
 * kWh from local hour `from_hour` (inclusive) to `to_hour` (exclusive).
 */
export type GridTariffBand = {
  from_hour: number;
  to_hour: number;
  rate: number;
};

/** Tier breakdown embedded in billing_line_items.tier_breakdown JSONB. */
export type TierBreakdown = {
  label: string;
  kwh: number;
  amount: number;
};

/**
 * The site checks plugin's records (20261221100000, 20261221110000, RFC
 * #525). Read by staff of the organization; written only by the
 * fn_site_checks_* functions.
 */
export type CheckList = Database["public"]["Tables"]["check_lists"]["Row"];
export type CheckListVersion = Database["public"]["Tables"]["check_list_versions"]["Row"];
export type CheckLine = Database["public"]["Tables"]["check_lines"]["Row"];
export type CheckRun = Database["public"]["Tables"]["check_runs"]["Row"];
export type CheckResult = Database["public"]["Tables"]["check_results"]["Row"];
export type CheckResultChange = Database["public"]["Tables"]["check_result_changes"]["Row"];
export type CheckPhoto = Database["public"]["Tables"]["check_photos"]["Row"];
