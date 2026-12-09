/**
 * The ids Monitoring's surface goes by (MON 6, #473; RFC #454 § 7.1), and
 * the pages it lives at. Pure, so the models, the loaders, the examples and
 * the contribution (../surface.ts) spell them one way.
 */
import type { Href } from "@/lib/gui/contract";

export const INCIDENTS_VIEW = "monitoring.incidents";
export const INCIDENT_VIEW = "monitoring.incident";
export const RULES_VIEW = "monitoring.rules";

/** The watchers: open incidents, and microgrids whose checking has stopped or cannot run (RFC § 6). */
export const INCIDENTS_SIGNAL = "monitoring.incidents";
export const CHECKING_SIGNAL = "monitoring.checking";

/** The one action; MONITORING_SURFACE (../surface.ts) defines it. */
export const SET_RULE_ACTION = { id: "monitoring.set-rule", title: "Set rule" } as const;

/** The links the views give, by id. */
export const LINKS = {
  incidents: "monitoring.incidents-list",
  rules: "monitoring.rules",
  subscriptions: "monitoring.subscriptions",
  operationsDay: "monitoring.operations-day",
  investigations: "monitoring.investigations",
  backend: "monitoring.backend",
} as const;

export const incidentsHref = (microgridId: string): Href => `/microgrids/${microgridId}/incidents`;
export const incidentHref = (microgridId: string, incidentId: string): Href => `/microgrids/${microgridId}/incidents/${incidentId}`;
export const rulesHref = (microgridId: string): Href => `/microgrids/${microgridId}/setup/monitoring`;

/**
 * Pages of other plugins the views link to: Notifying's subscriptions page
 * (src/lib/notifying/surface/names.ts), metering's Operations day and
 * backend setup, and the investigations list. Written out, not imported, so
 * Monitoring imports nothing of Notifying but its topic contract
 * (../__tests__/boundary.test.ts); a link whose page moves stops passing the
 * host's released-page check, and the view's tests read each one.
 */
export const subscriptionsHref = (organizationId: string): Href => `/organizations/${organizationId}/notifications`;
export const operationsDayHref = (microgridId: string, date: string): Href => `/microgrids/${microgridId}/operations?date=${date}`;
export const investigationsHref = (microgridId: string): Href => `/microgrids/${microgridId}/investigations`;
export const backendHref = (microgridId: string): Href => `/microgrids/${microgridId}/setup/openems-backend`;

/** The topic Monitoring's notices go under (RFC § 4.6): what the incident page counts notices of. */
export const INCIDENT_TOPIC = "monitoring.incident";
