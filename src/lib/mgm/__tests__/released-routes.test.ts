/**
 * Allowlist tests for the MGM release gate (issue #4 review).
 *
 * `isReleasedRoute` is the middleware's explicit allowlist: every released
 * page and API must match, and every inherited-but-unreleased surface must
 * not. When Release 3 ships billing, its routes get their own section here
 * — and their tests.
 */
import { describe, expect, it } from "vitest";
import { isReleasedRoute } from "../released-routes";

describe("isReleasedRoute", () => {
  it.each([
    // Release 1 survivors.
    "/",
    "/login",
    "/setup",
    "/review",
    "/organizations",
    "/organizations/abc",
    "/communities",
    "/microgrids",
    "/microgrids/abc",
    "/microgrids/abc/setup/tenants",
    "/settings/plugins",
    "/api/mgm/bootstrap",
    "/api/communities",
    "/api/microgrids/abc",
    "/api/tenants/with-meter",
    "/api/tenants/abc",
    // Release 2 pages.
    "/microgrids/abc/setup",
    "/microgrids/abc/setup/openems-backend",
    "/microgrids/abc/setup/edges",
    "/microgrids/abc/setup/edges/edge-1",
    "/microgrids/abc/setup/edges/shared",
    "/microgrids/abc/setup/tenants/hh-1",
    // Release 2 APIs.
    "/api/microgrids/abc/openems-backend",
    "/api/microgrids/abc/openems-backend/discover",
    "/api/microgrids/abc/openems-backend/test",
    "/api/microgrids/abc/edges/register",
    "/api/edges",
    "/api/edges/edge-1",
    "/api/edges/edge-1/discover-devices",
    "/api/edges/edge-1/delete-preview",
    "/api/devices",
    "/api/devices/dev-1",
    "/api/metering/readings",
    "/api/tenants/hh-1/assignments",
    "/api/meter-readings/opening",
    // Release 3 pages.
    "/microgrids/abc/billing",
    "/microgrids/abc/billing/period-1",
    "/microgrids/abc/billing/period-1/history",
    "/microgrids/abc/billing/period-1/close",
    "/microgrids/abc/billing/period-1/send",
    "/microgrids/abc/billing/period-1/not-billed",
    "/microgrids/abc/setup/rates",
    "/communities/abc/invoice",
    // Release 3 APIs.
    "/api/rate-schedules",
    "/api/rate-schedules/rs-1",
    "/api/billing-review/preview",
    "/api/billing-periods",
    "/api/billing-periods/abc",
    "/api/billing-periods/abc/close",
    "/api/billing-periods/abc/audit-log",
    "/api/billing-periods/abc/export-csv",
    "/api/billing-periods/abc/generate-from-meters",
    "/api/billing-periods/abc/tenants/def/bill-from-readings",
    "/api/billing-line-items/abc",
    "/api/billing-line-items/abc/payment-status",
    "/api/billing-line-items/abc/pdf",
    "/api/billing-line-items/abc/usage",
    "/api/billing-line-items/abc/regenerate",
    "/api/communities/abc/invoice-config",
    "/api/communities/abc/invoice-preview",
    "/api/communities/abc/invoice-logo",
    // Release 4 (payments): Pesapal provider plugin.
    "/api/billing-line-items/abc/pay",
    "/api/payments/ipn",
    "/api/payments/attempts/abc/refresh",
    "/api/payments/attempts/abc/reconcile",
    "/api/payments/reconcile-worker",
    "/p/abc123",
    "/payment/callback",
    "/microgrids/abc/billing/period-1/payments",
    "/microgrids/abc/billing/period-1/payment-setup",
    "/communities/abc/payment",
    // Operations: the daily operations view (?date= is a query, not a path).
    "/microgrids/mg-1/operations",
    "/microgrids/mg-1/operations/savings",
    // Install metadata: the web app manifest.
    "/manifest.webmanifest",
    // The GUI host.
    "/api/gui/view",
    "/api/gui/prepare",
    "/api/gui/signals",
    "/api/gui/search",
    // The GUI host's manifest and catalog, which the command line reads, and
    // the agent listing, which `mgm mcp` reads (#300).
    "/api/gui/manifest",
    "/api/gui/catalog",
    "/api/gui/agent/places",
    // Operations APIs: grid tariffs and savings settings.
    "/api/microgrids/mg-1/grid-tariffs",
    "/api/microgrids/mg-1/grid-tariffs/gt-1",
    "/api/microgrids/mg-1/savings-settings",
    "/go/billing.periods",
    "/go/metering.operations",
    // Tenant access (RFC mgm#197 § 6): give access, remove one by its id.
    "/api/tenants/t-1/access",
    "/api/tenants/t-1/access/a-1",
    // Ending another person's connected app (#273).
    "/api/tenants/t-1/access/a-1/apps/end",
    "/api/users/u-1/apps/end",
    // Tenant app (RFC mgm#197): the home, the month and the day.
    "/my",
    "/my/usage",
    "/my/usage/day",
    "/my/apps",
    // Investigations: the list, one investigation, start and cancel.
    "/microgrids/abc/investigations",
    "/microgrids/abc/investigations/op-1",
    "/api/microgrids/abc/investigations",
    "/api/microgrids/abc/investigations/op-1/cancel",
    // Sign-in for clients that are not a browser and `mgm logout` (#271, #297, #300).
    "/oauth/consent",
    "/oauth/code",
    "/oauth/apps",
    "/api/auth/discovery",
    "/api/auth/logout",
    "/api/auth/oauth/approvals",
    "/api/auth/connected-apps/7c0f3a5e-1b2d-4e8f-9a6b-3c4d5e6f7a8b",
    "/settings/connected-apps",
  ])("allows released route %s", (path) => {
    expect(isReleasedRoute(path)).toBe(true);
  });

  it.each([
    "/api/openems/status",
    "/microgrids/abc/setup/edges/edge-1/devices/extra",
    "/api/microgrids/abc/openems-backend/unknown",
    "/api/edges/edge-1/unknown",
    "/api/edges/edge-1/delete-preview/extra",
    "/api/metering",
    "/api/meter-readings",
    "/settings",
    "/admin",
    "/microgrids/abc/billing/period-1/close/extra",
    "/api/billing-periods/abc/generate-from-meters/extra",
    "/api/billing-periods/abc/tenants",
    "/api/billing-periods/abc/tenants/def",
    "/api/billing-periods/abc/tenants/def/bill-from-readings/extra",
    "/api/billing-periods/abc/tenants//bill-from-readings",
    "/api/billing-periods/abc/generate",
    // Removed once nothing called them (#201's Deletes).
    "/api/billing/generate",
    "/api/billing/regenerate-preview",
    "/api/billing-line-items/abc/url",
    "/api/payments/attempts",
    "/api/payments/attempts/abc",
    "/api/openems/energy",
    "/microgrids/abc/billing/period-1/send/extra",
    "/microgrids/abc/billing/period-1/not-billed/extra",
    "/microgrids/abc/billing/period-1/payments/extra",
    "/microgrids/abc/billing/period-1/payment-setup/extra",
    "/microgrids/mg-1/operations/extra",
    "/microgrids/mg-1/operations/savings/extra",
    "/manifest.json",
    "/icons/manifest.webmanifest",
    // The pre-#50 tenants URL has no page and no released route; it stays a
    // 404. Tenants live under setup/tenants.
    "/microgrids/abc/tenants",
    // The GUI host releases one route at a time.
    "/api/gui",
    "/api/gui/manifest/extra",
    "/api/gui/catalog/x",
    "/api/gui/catalogs",
    "/api/gui/view/extra",
    "/api/gui/prepare/x",
    "/api/gui/signals/x",
    "/api/gui/search/extra",
    "/api/gui/searches",
    "/api/microgrids/mg-1/grid-tariffs/gt-1/extra",
    "/api/microgrids/mg-1/savings-settings/extra",
    "/api/grid-tariffs",
    // /go takes one nav id and nothing else.
    "/go",
    "/go/billing.periods/extra",
    // Tenant access takes a unit and at most one access id.
    "/api/tenants/t-1/access/a-1/extra",
    "/api/tenants/t-1/access/a-1/apps",
    "/api/tenants/t-1/access/a-1/apps/end/extra",
    "/api/tenants/t-1/access/apps/end",
    "/api/users/u-1/apps",
    "/api/users/u-1/apps/end/extra",
    "/api/tenants/t-1/accessx",
    "/api/tenants/t-1/access-list",
    // The tenant pages take the unit, month and date as query parameters,
    // never as path segments.
    "/my/other",
    "/my/t-1",
    "/my/usage/extra",
    "/my/usage/day/extra",
    "/my/apps/extra",
    "/my/usage/apps",
    "/My",
    "/myx",
    // An investigation is read through its page, never an API route of its
    // own, and takes one id and at most the cancel step.
    "/microgrids/abc/investigations/op-1/extra",
    "/api/microgrids/abc/investigations/op-1",
    "/api/microgrids/abc/investigations/op-1/cancel/extra",
    "/api/microgrids/abc/investigations/op-1/start",
    // The client sign-in routes are exactly these paths.
    "/oauth",
    "/oauth/authorize",
    "/oauth/consent/extra",
    "/oauth/codes",
    "/oauth/apps/x",
    "/api/auth",
    "/api/auth/oauth",
    "/api/auth/oauth/approvals/x",
    "/api/auth/discovery/extra",
    "/api/auth/logouts",
    "/api/auth/connected-apps",
    "/api/auth/connected-apps/x/y",
    "/settings/connected-apps/x",
    // The agent listing is exactly its path.
    "/api/gui/agent",
    "/api/gui/agent/places/x",
    "/api/gui/agent/other",
  ])("blocks unreleased route %s", (path) => {
    expect(isReleasedRoute(path)).toBe(false);
  });

  it("tolerates a trailing slash", () => {
    expect(isReleasedRoute("/microgrids/abc/setup/edges/")).toBe(true);
    expect(isReleasedRoute("/api/metering/readings/")).toBe(true);
    expect(isReleasedRoute("/microgrids/mg-1/operations/")).toBe(true);
    expect(isReleasedRoute("/api/gui/view/")).toBe(true);
    expect(isReleasedRoute("/api/gui/prepare/")).toBe(true);
    expect(isReleasedRoute("/api/gui/signals/")).toBe(true);
    expect(isReleasedRoute("/api/gui/search/")).toBe(true);
    expect(isReleasedRoute("/api/microgrids/mg-1/savings-settings/")).toBe(true);
    expect(isReleasedRoute("/go/billing.periods/")).toBe(true);
    expect(isReleasedRoute("/api/tenants/t-1/access/")).toBe(true);
    expect(isReleasedRoute("/api/tenants/t-1/access/a-1/")).toBe(true);
    expect(isReleasedRoute("/my/")).toBe(true);
    expect(isReleasedRoute("/my/usage/day/")).toBe(true);
    expect(isReleasedRoute("/microgrids/abc/investigations/")).toBe(true);
    expect(isReleasedRoute("/api/microgrids/abc/investigations/")).toBe(true);
    expect(isReleasedRoute("/api/gui/catalog/")).toBe(true);
    expect(isReleasedRoute("/oauth/code/")).toBe(true);
    expect(isReleasedRoute("/api/gui/agent/places/")).toBe(true);
  });
});
