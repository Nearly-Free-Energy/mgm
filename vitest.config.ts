import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // Per-file environment overrides (vitest 4.x equivalent of environmentMatchGlobs):
    // component tests run in jsdom, lib tests run in node.
    // Use @vitest-environment directive in test files or projects array in workspace config.
    projects: [
      {
        extends: true,
        test: {
          name: "components",
          include: ["src/components/**/*.test.{ts,tsx}"],
          environment: "jsdom",
          // Multi-step wizard tests walk through 3-4 steps via
          // fireEvent + waitFor; the default 5s testTimeout occasionally
          // races under CI/local contention. 15s headroom — a legitimately
          // deadlocked test still fails fast.
          testTimeout: 15_000,
        },
      },
      {
        extends: true,
        test: {
          name: "lib",
          // Exclude RLS tests from the general lib project — they run in their own project.
          include: ["src/lib/**/*.test.{ts,tsx}"],
          exclude: [
            "src/lib/supabase/__tests__/rls.test.ts",
            "src/lib/supabase/__tests__/community_plugin.test.ts",
            "src/lib/supabase/__tests__/metering.test.ts",
            "src/lib/supabase/__tests__/ems_bearer_token.test.ts",
            "src/lib/supabase/__tests__/ems_keycloak_client.test.ts",
            "src/lib/supabase/__tests__/fn_list_visible_users.test.ts",
            "src/lib/supabase/__tests__/user_profiles_rls.test.ts",
            "src/lib/supabase/__tests__/dek-bootstrap.test.ts",
            "src/lib/supabase/__tests__/payment_state_machine.test.ts",
            "src/lib/supabase/__tests__/apply_payment_event_authz.test.ts",
            "src/lib/supabase/__tests__/billing_audit_log.test.ts",
            "src/lib/supabase/__tests__/billing_audit_log_writers.test.ts",
            "src/lib/supabase/__tests__/audit_actor_kind.test.ts",
            "src/lib/supabase/__tests__/invoice_counters.test.ts",
            "src/lib/supabase/__tests__/invoice_logos_bucket.test.ts",
            "src/lib/supabase/__tests__/set_invoice_logo.test.ts",
            "src/lib/supabase/__tests__/ems_config_access.test.ts",
            "src/lib/supabase/__tests__/ems_basic_auth_credentials.test.ts",
            "src/lib/supabase/__tests__/billing_period_timezone.test.ts",
            "src/lib/supabase/__tests__/billing_period_delete_guard.test.ts",
            "src/lib/supabase/__tests__/keep_closed_and_paid_billing.test.ts",
            "src/lib/supabase/__tests__/payment_repeated_verification.test.ts",
            "src/lib/supabase/__tests__/payment_account_create.test.ts",
            "src/lib/supabase/__tests__/grid_tariffs.test.ts",
            "src/lib/supabase/__tests__/grid_tariff_bands.test.ts",
            "src/lib/billing/__tests__/seed-reading.test.ts",
            "src/lib/__tests__/invite-user-rpc.test.ts",
            "src/lib/runtime/__tests__/gate.db.test.ts",
            "src/lib/gui/host/server/__tests__/entities.db.test.ts",
            "src/lib/gui/host/server/__tests__/manifest.db.test.ts",
            "src/lib/gui/host/server/__tests__/credential-canary.db.test.ts",
            "src/lib/gui/host/server/__tests__/assistant-read.db.test.ts",
            "src/lib/gui/__tests__/repeat.db.test.ts",
            "src/lib/supabase/__tests__/credential_key.test.ts",
            "src/lib/supabase/__tests__/credential_key_reach.test.ts",
            "src/lib/supabase/__tests__/tenant_access.test.ts",
            "src/lib/tenant-app/__tests__/usage.db.test.ts",
            "src/lib/supabase/__tests__/meter_readings_insert_only.test.ts",
            "src/lib/supabase/__tests__/openems_id_format.test.ts",
            "src/lib/community-management/__tests__/actions.db.test.ts",
            "src/lib/organization-directory/__tests__/actions.db.test.ts",
            "src/lib/billing/__tests__/actions.db.test.ts",
            "src/lib/supabase/__tests__/auth_access_token_hook.test.ts",
            "src/lib/supabase/__tests__/auth_access_token_hook_clients.test.ts",
            "src/lib/supabase/__tests__/client_consent.test.ts",
            "src/lib/supabase/__tests__/agent_role.test.ts",
            "src/lib/supabase/__tests__/client_sessions_end.test.ts",
            "src/lib/supabase/__tests__/audit_client_id.test.ts",
            "src/lib/runtime/__tests__/bearer-session.db.test.ts",
            "src/lib/supabase/__tests__/operation_records.test.ts",
            "src/lib/supabase/__tests__/operation_capture.test.ts",
            "src/lib/supabase/__tests__/operation_result.test.ts",
            "src/lib/operations/__tests__/operations.db.test.ts",
            "src/lib/operations/__tests__/start.db.test.ts",
            "src/lib/operations/investigator/__tests__/cases.db.test.ts",
            // Component tests of the interface kit and host run in the
            // "gui" project below, in jsdom. Without this line each would
            // also run here, in node, and fail.
            "src/lib/gui/**/*.test.tsx",
          ],
          environment: "node",
        },
      },
      {
        extends: true,
        test: {
          name: "gui",
          // Interface code: interface packages under src/gui, and the
          // component tests of the interface kit and host under src/lib/gui.
          // Node-only tests under src/lib/gui (*.test.ts) stay in "lib".
          include: ["src/gui/**/*.test.{ts,tsx}", "src/lib/gui/**/*.test.tsx"],
          environment: "jsdom",
          // Stand-ins for the browser APIs jsdom lacks, and a matchMedia
          // whose viewport width a test can set.
          setupFiles: ["src/test/gui-setup.ts"],
          // Same headroom as "components": these tests open menus, sheets
          // and dialogs through several fireEvent + waitFor steps.
          testTimeout: 15_000,
        },
      },
      {
        extends: true,
        test: {
          name: "rls",
          // RLS tests hit a live local Supabase — must be single-threaded to avoid
          // fixture-state collisions across test files sharing the same DB.
          // fileParallelism: false ensures tests within this project run sequentially.
          include: [
            "src/lib/supabase/__tests__/rls.test.ts",
            "src/lib/supabase/__tests__/community_plugin.test.ts",
            "src/lib/supabase/__tests__/metering.test.ts",
            "src/lib/supabase/__tests__/ems_bearer_token.test.ts",
            "src/lib/supabase/__tests__/ems_keycloak_client.test.ts",
            "src/lib/supabase/__tests__/fn_list_visible_users.test.ts",
            "src/lib/supabase/__tests__/user_profiles_rls.test.ts",
            "src/lib/supabase/__tests__/dek-bootstrap.test.ts",
            "src/lib/supabase/__tests__/payment_state_machine.test.ts",
            "src/lib/supabase/__tests__/apply_payment_event_authz.test.ts",
            "src/lib/supabase/__tests__/billing_audit_log.test.ts",
            "src/lib/supabase/__tests__/billing_audit_log_writers.test.ts",
            "src/lib/supabase/__tests__/audit_actor_kind.test.ts",
            "src/lib/supabase/__tests__/invoice_counters.test.ts",
            "src/lib/supabase/__tests__/invoice_logos_bucket.test.ts",
            "src/lib/supabase/__tests__/set_invoice_logo.test.ts",
            "src/lib/supabase/__tests__/ems_config_access.test.ts",
            "src/lib/supabase/__tests__/ems_basic_auth_credentials.test.ts",
            "src/lib/supabase/__tests__/billing_period_timezone.test.ts",
            "src/lib/supabase/__tests__/billing_period_delete_guard.test.ts",
            "src/lib/supabase/__tests__/keep_closed_and_paid_billing.test.ts",
            "src/lib/supabase/__tests__/payment_repeated_verification.test.ts",
            "src/lib/supabase/__tests__/payment_account_create.test.ts",
            "src/lib/supabase/__tests__/grid_tariffs.test.ts",
            "src/lib/supabase/__tests__/grid_tariff_bands.test.ts",
            "src/lib/billing/__tests__/seed-reading.test.ts",
            "src/lib/__tests__/invite-user-rpc.test.ts",
            "src/lib/runtime/__tests__/gate.db.test.ts",
            "src/lib/gui/host/server/__tests__/entities.db.test.ts",
            "src/lib/gui/host/server/__tests__/manifest.db.test.ts",
            "src/lib/gui/host/server/__tests__/credential-canary.db.test.ts",
            "src/lib/gui/host/server/__tests__/assistant-read.db.test.ts",
            "src/lib/gui/__tests__/repeat.db.test.ts",
            "src/lib/supabase/__tests__/credential_key.test.ts",
            "src/lib/supabase/__tests__/credential_key_reach.test.ts",
            "src/lib/supabase/__tests__/tenant_access.test.ts",
            "src/lib/tenant-app/__tests__/usage.db.test.ts",
            "src/lib/supabase/__tests__/meter_readings_insert_only.test.ts",
            "src/lib/supabase/__tests__/openems_id_format.test.ts",
            "src/lib/community-management/__tests__/actions.db.test.ts",
            "src/lib/organization-directory/__tests__/actions.db.test.ts",
            "src/lib/billing/__tests__/actions.db.test.ts",
            "src/lib/supabase/__tests__/auth_access_token_hook.test.ts",
            "src/lib/supabase/__tests__/auth_access_token_hook_clients.test.ts",
            "src/lib/supabase/__tests__/client_consent.test.ts",
            "src/lib/supabase/__tests__/client_sessions_end.test.ts",
            "src/lib/supabase/__tests__/audit_client_id.test.ts",
            "src/app/api/auth/oauth/approvals/__tests__/sign-in.db.test.ts",
            "src/lib/supabase/__tests__/agent_role.test.ts",
            "src/app/api/auth/logout/__tests__/logout.db.test.ts",
            "src/lib/runtime/__tests__/bearer-session.db.test.ts",
            "src/lib/supabase/__tests__/operation_records.test.ts",
            "src/lib/supabase/__tests__/operation_capture.test.ts",
            "src/lib/supabase/__tests__/operation_result.test.ts",
            "src/lib/operations/__tests__/operations.db.test.ts",
            "src/lib/operations/__tests__/start.db.test.ts",
            "src/lib/operations/investigator/__tests__/cases.db.test.ts",
            "packages/mgm-cli/src/__tests__/cli.db.test.ts",
            "src/app/api/users/[id]/resend-invite/__tests__/rls-route.test.ts",
            "src/app/api/users/invite/__tests__/rls-route.test.ts",
            "src/app/api/gui/view/__tests__/site-day.db.test.ts",
            "src/app/api/gui/view/__tests__/tenant-usage.db.test.ts",
            "src/app/api/tenants/[id]/access/__tests__/rls-route.test.ts",
            "src/app/api/communities/[id]/invoice-logo/__tests__/rls-route.test.ts",
            "src/app/api/gui/view/__tests__/periods.db.test.ts",
            "src/app/api/gui/view/__tests__/period-review.db.test.ts",
            "src/app/api/gui/view/__tests__/period-history.db.test.ts",
            "src/app/api/gui/view/__tests__/investigations.db.test.ts",
            "src/app/api/gui/view/__tests__/close-checklist.db.test.ts",
            "src/app/api/gui/view/__tests__/send-queue.db.test.ts",
            "src/app/api/gui/view/__tests__/bill-attempts.db.test.ts",
            "src/app/api/gui/view/__tests__/payment-setup.db.test.ts",
            "src/app/api/gui/view/__tests__/not-billed.db.test.ts",
            "src/app/api/payments/attempts/[id]/__tests__/reconcile.db.test.ts",
            "src/app/api/billing-line-items/[lineItemId]/regenerate/__tests__/regenerate.db.test.ts",
            "src/app/api/billing-line-items/[lineItemId]/usage/__tests__/usage.db.test.ts",
            "src/app/api/billing-periods/[periodId]/generate-from-meters/__tests__/generate-from-meters.db.test.ts",
            "src/app/api/billing-periods/[periodId]/tenants/[tenantId]/bill-from-readings/__tests__/bill-from-readings.db.test.ts",
            "src/app/api/gui/signals/__tests__/signals.db.test.ts",
            "src/app/api/gui/view/__tests__/today.db.test.ts",
            "src/app/api/gui/catalog/__tests__/catalog.db.test.ts",
            "src/app/api/gui/manifest/__tests__/manifest.db.test.ts",
          ],
          environment: "node",
          fileParallelism: false,
        },
      },
      {
        extends: true,
        test: {
          name: "cli",
          // The mgm command line (packages/mgm-cli). Its test against a real
          // installation runs in the "rls" project.
          include: ["packages/mgm-cli/**/*.test.ts"],
          exclude: ["packages/mgm-cli/**/*.db.test.ts"],
          environment: "node",
        },
      },
      {
        extends: true,
        test: {
          name: "app",
          // Server-component tests (node environment) co-located with page files.
          include: ["src/app/**/*.test.{ts,tsx}"],
          // Exclude RLS-mode integration tests that live under src/app — they
          // run in the `rls` project (live local Supabase, sequential).
          exclude: [
            "src/app/api/auth/oauth/approvals/__tests__/sign-in.db.test.ts",
            "src/app/api/auth/logout/__tests__/logout.db.test.ts",
            "src/app/api/users/[id]/resend-invite/__tests__/rls-route.test.ts",
            "src/app/api/users/invite/__tests__/rls-route.test.ts",
            "src/app/api/gui/view/__tests__/site-day.db.test.ts",
            "src/app/api/gui/view/__tests__/tenant-usage.db.test.ts",
            "src/app/api/tenants/[id]/access/__tests__/rls-route.test.ts",
            "src/app/api/communities/[id]/invoice-logo/__tests__/rls-route.test.ts",
            "src/app/api/gui/view/__tests__/periods.db.test.ts",
            "src/app/api/gui/view/__tests__/period-review.db.test.ts",
            "src/app/api/gui/view/__tests__/period-history.db.test.ts",
            "src/app/api/gui/view/__tests__/investigations.db.test.ts",
            "src/app/api/gui/view/__tests__/close-checklist.db.test.ts",
            "src/app/api/gui/view/__tests__/send-queue.db.test.ts",
            "src/app/api/gui/view/__tests__/bill-attempts.db.test.ts",
            "src/app/api/gui/view/__tests__/payment-setup.db.test.ts",
            "src/app/api/gui/view/__tests__/not-billed.db.test.ts",
            "src/app/api/payments/attempts/[id]/__tests__/reconcile.db.test.ts",
            "src/app/api/billing-line-items/[lineItemId]/regenerate/__tests__/regenerate.db.test.ts",
            "src/app/api/billing-line-items/[lineItemId]/usage/__tests__/usage.db.test.ts",
            "src/app/api/billing-periods/[periodId]/generate-from-meters/__tests__/generate-from-meters.db.test.ts",
            "src/app/api/billing-periods/[periodId]/tenants/[tenantId]/bill-from-readings/__tests__/bill-from-readings.db.test.ts",
            "src/app/api/gui/signals/__tests__/signals.db.test.ts",
            "src/app/api/gui/view/__tests__/today.db.test.ts",
            "src/app/api/gui/catalog/__tests__/catalog.db.test.ts",
            "src/app/api/gui/manifest/__tests__/manifest.db.test.ts",
          ],
          environment: "node",
        },
      },
    ],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // Next.js provides `server-only` as a compiler-level virtual module.
      // In vitest (no Next compiler) we alias to an empty stub so modules
      // guarded by `import 'server-only'` can be exercised in tests.
      "server-only": path.resolve(__dirname, "./src/test/server-only-stub.ts"),
    },
  },
});
