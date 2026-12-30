import "server-only";

/**
 * What Monitoring contributes to GUIs (src/lib/gui/surface.ts; MON 6, #473;
 * RFC #454 § 6, § 7.1): a microgrid's incidents as the
 * `monitoring.incidents` view, one incident as the `monitoring.incident`
 * view, the microgrid's rules as the `monitoring.rules` view, the
 * `monitoring.incidents` and `monitoring.checking` watchers, the one action
 * that writes, `monitoring.set-rule`, and the plugin's own entity kind,
 * `monitoring.incident`, so a path can name an incident and the host
 * resolves it to its organization through `incidentOrganization`
 * (./surface/incident.ts).
 *
 * The incident views read stored incidents through
 * `composeMonitoringReader`, which asks no plugin gate, so they stay
 * readable while Monitoring is off (RFC § 4.9); the host shows the gate's
 * notice then. Nothing on them is read live. The rules view reads through
 * `composeMonitoring`, which refuses while the plugin is off, as setting a
 * rule does. The incidents list is attached to the microgrid as a tab,
 * after the Operations day; a plugin that is off is left out of an entity's
 * tabs, and Monitoring is off for every organization until a manager turns
 * it on, so no tab shows before then. There is no navigation entry: the
 * tab, the links between the three views and the watchers' signals reach
 * them.
 *
 * The watchers read stored rows only. `monitoring.incidents` gives one
 * signal per open incident, critical first; `monitoring.checking` one per
 * microgrid that is not being checked (./surface/checking-signals-model.ts).
 * The host runs both only while Monitoring is on. With Monitoring on, an
 * offline gateway shows twice, as Metering's `metering.edge-status` signal
 * and as an incident (decision 9, ./surface/incidents-signals-model.ts).
 *
 * None carries `agent: "read"`: no Monitoring view or watcher is on the
 * assistant read list (src/lib/gui/assistant-reads.ts), and
 * ASSISTANT_READING in src/lib/gui/host/server/contribution-schema.ts keeps
 * the plugin "refused" until a pull request lists one (RFC #454 non-goals).
 *
 * The action is human only and `targeted: false`, started from the rules
 * view (`startsFrom: "view"`), whose rows give each rule's stored settings,
 * or its defaults, as the form's starting values: a PUT replaces the whole
 * rule. It is "safe" to repeat: a second identical send finds the rule as it
 * is and changes nothing (20261212180000), as
 * src/lib/gui/__tests__/repeat/monitoring.ts sends it to show. An incident
 * is never closed by hand (RFC § 7.1), so no action touches one.
 */
import type { Contribution } from "@/lib/gui/surface";
import { MONITORING_INCIDENT_ENTITY_KIND, MONITORING_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { SET_RULE_BODY_VERSION, SetRuleBody } from "./schemas";
import { loadCheckingSignals } from "./surface/checking-signals";
import {
  CHECKING_SIGNAL_EXAMPLES,
  INCIDENT_EXAMPLES,
  INCIDENTS_EXAMPLES,
  INCIDENTS_SIGNAL_EXAMPLES,
  RULES_EXAMPLES,
} from "./surface/examples";
import { incidentOrganization, loadIncident } from "./surface/incident";
import { INCIDENT_KEYS } from "./surface/incident-model";
import { loadIncidents } from "./surface/incidents";
import { INCIDENTS_KEYS } from "./surface/incidents-model";
import { loadIncidentSignals } from "./surface/incidents-signals";
import {
  CHECKING_SIGNAL,
  INCIDENT_VIEW,
  INCIDENTS_SIGNAL,
  INCIDENTS_VIEW,
  RULES_VIEW,
  SET_RULE_ACTION,
} from "./surface/names";
import { loadRules } from "./surface/rules";
import { RULES_KEYS } from "./surface/rules-model";

export const MONITORING_SURFACE: Contribution = {
  plugin: MONITORING_PLUGIN_NAME,
  views: [
    {
      id: INCIDENTS_VIEW,
      kind: "collection",
      path: "/microgrids/[id]/incidents",
      params: { id: "microgrid" },
      entity: "id",
      // After Operations (metering.site-day, order 10) and before Investigations (order 90).
      attach: { to: "microgrid", order: 20, hint: "tab" },
      cost: "db",
      declares: { keys: INCIDENTS_KEYS },
      examples: INCIDENTS_EXAMPLES,
      load: loadIncidents,
    },
    {
      id: INCIDENT_VIEW,
      kind: "record",
      path: "/microgrids/[id]/incidents/[incidentId]",
      params: { id: "microgrid", incidentId: MONITORING_INCIDENT_ENTITY_KIND },
      entity: "incidentId",
      cost: "db",
      // One field per meter of a meter voltage summary, `meter_<device id>`
      // (MON 7, #474). A view that declares a prefix can carry no assistant
      // mark, which keeps the meters' names out of any assistant read.
      declares: { keys: INCIDENT_KEYS, prefixes: ["meter_"] },
      examples: INCIDENT_EXAMPLES,
      load: loadIncident,
    },
    {
      id: RULES_VIEW,
      kind: "record",
      path: "/microgrids/[id]/setup/monitoring",
      params: { id: "microgrid" },
      entity: "id",
      cost: "db",
      declares: { keys: RULES_KEYS },
      examples: RULES_EXAMPLES,
      load: loadRules,
    },
  ],
  actions: [
    // One confirmation: it changes what Monitoring checks on the microgrid,
    // and so what staff are told, until it is changed back.
    {
      ...SET_RULE_ACTION,
      target: "microgrid",
      input: SetRuleBody,
      inputVersion: SET_RULE_BODY_VERSION,
      method: "PUT",
      path: "/api/microgrids/[id]/monitoring/rules",
      bind: { path: { id: "microgrid" } },
      risk: "write",
      confirm: "confirm",
      humanOnly: true,
      repeat: "safe",
      targeted: false,
      // Its form starts at the rule the row shows, stored or default.
      startsFrom: "view",
    },
  ],
  signals: [
    { id: INCIDENTS_SIGNAL, load: loadIncidentSignals, examples: INCIDENTS_SIGNAL_EXAMPLES },
    { id: CHECKING_SIGNAL, load: loadCheckingSignals, examples: CHECKING_SIGNAL_EXAMPLES },
  ],
  entities: [{ kind: MONITORING_INCIDENT_ENTITY_KIND, organizationOf: incidentOrganization }],
};
