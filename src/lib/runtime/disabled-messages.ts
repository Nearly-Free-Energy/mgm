import type { MgmPluginName } from "@/lib/plugins/bundled";

/**
 * Copy shown when a plugin is off. It is repeated, with the 409/503 policy
 * and the 503 wording in `MgmGate.check` (./gate.ts), by code that refuses without calling
 * the gate: the composers (`composeBilling`, `composeMetering`,
 * `composeCommunityManagement`, `composeOperations`, `composeNotifying`,
 * `composeMonitoring`, `composeErpnext`), the capabilities' re-checks before
 * a write (`requirePlugin` in billing/, metering/, operations/, notifying/,
 * monitoring/ and erpnext/capability.ts, `requireCommunityPlugin` in
 * community-management/operations/shared.ts) and
 * the Payments checkout (`requirePlugins` in payments/capability.ts). If the
 * copy or the policy changes, change each of them too; the refusals are
 * compared with this gate's in runtime/__tests__/compose-fail-closed.test.ts
 * and payments/__tests__/capability-gating.test.ts. The gate
 * reads it from here, a module that imports only a type, so a view's
 * examples can show the gate's own notice without importing the gate, which
 * imports the runtime root and so the surface the examples are part of
 * (billing's invoice-settings-examples.ts).
 */
export const DISABLED_MESSAGES: Readonly<Partial<Record<MgmPluginName, string>>> = {
  "community-management":
    "Community management is disabled for this organization. Enable it in Settings → Plugins; existing records are preserved.",
  metering:
    "Metering is disabled for this organization. Enable it in Settings → Plugins; configuration, assignments, and readings are preserved.",
  billing:
    "Billing is disabled for this organization. Enable it in Settings → Plugins; tariffs, periods, bills, and payment history are preserved.",
  payments:
    "Payments are disabled for this organization. Enable them in Settings → Plugins; history is preserved, and verification and reconciliation stay available.",
  pesapal:
    "The Pesapal provider is disabled for this organization. Enable it in Settings → Plugins; history is preserved.",
  // Read by tenants as well as staff (composeTenantApp), so it names who
  // turns it on rather than telling the reader to.
  "tenant-app":
    "The tenant app is not turned on for this organization. An organization manager turns it on in Settings → Plugins; tenant access is preserved.",
  // Off by default, like the tenant app, so it says who turns it on.
  // OPERATIONS_DISABLED_MESSAGE in src/lib/operations/errors.ts repeats it.
  operations:
    "Investigations are turned off for this organization. An organization manager turns them on in Settings → Plugins; stored investigations are preserved.",
  // Off by default, like the tenant app, so it says who turns it on.
  // NOTIFYING_DISABLED_MESSAGE in src/lib/notifying/errors.ts repeats it.
  notifying:
    "Notifying is turned off for this organization. An organization manager turns it on in Settings → Plugins; subscriptions are preserved.",
  // Off by default, like the tenant app, so it says who turns it on.
  // MONITORING_DISABLED_MESSAGE in src/lib/monitoring/errors.ts repeats it.
  monitoring:
    "Monitoring is turned off for this organization. An organization manager turns it on in Settings → Plugins; rules and incidents are preserved.",
  // Off by default, like the tenant app, so it says who turns it on.
  // ERPNEXT_DISABLED_MESSAGE in src/lib/erpnext/refusals.ts repeats it.
  erpnext:
    "The ERPNext plugin is turned off for this organization. An organization manager turns it on in Settings → Plugins; the connection and the record of what was posted are preserved.",
  // Off by default, like the tenant app, so it says who turns it on.
  // SITE_CHECKS_DISABLED_MESSAGE in src/lib/site-checks/refusals.ts repeats it.
  "site-checks":
    "Site checks is turned off for this organization. An organization manager turns it on in Settings → Plugins; checklists, runs and photos are preserved and stay readable.",
};
