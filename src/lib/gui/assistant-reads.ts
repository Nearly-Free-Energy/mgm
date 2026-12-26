import "server-only";

/**
 * The views and watchers an assistant may read: ADR-007 decision 8
 * (docs/adr/ADR-007-agentic-operation-and-model-data-boundary.md, PR #261).
 *
 * A view or watcher may carry `agent: "read"` only while it is on this list
 * with its kind; the contribution check (host/server/contribution-schema.ts)
 * refuses the mark on anything else when the contribution registers. Being
 * listed does not lift that check's other refusals: a view or watcher of a
 * plugin whose reading is refused there (billing, payments, Pesapal), a view
 * whose path names a tenant, device or billing or payment record, a view
 * that takes signals, a view that declares a key prefix and a view reached
 * from configure or system navigation are refused the mark whether listed
 * or not.
 *
 * A tenant view (`scope: "tenant"`) may be listed and marked like any other
 * view, with one meaning (ADR-007 decision 10, RFC #259 § 5): the host
 * serves it only to an agent client signed in as that tenant, for one of
 * their own units, while the tenant app and the assistant are both on for
 * the unit's organization (dispatchTenantView in host/server/view.ts), and
 * never to a staff member's assistant. Its entry sets `agentClient`:
 * without it no reader is served the view, since the in-process read
 * interface never serves a tenant view (readableView in
 * host/server/assistant-read.ts). The tenant's own id, as the view's
 * entity, and the unit label and display name are the only things about a
 * tenant its model may carry (ADR-007 decision 6).
 *
 * The list is the review that no mechanical check can make: whether a view's
 * cells and fields carry only what ADR-007 decision 6 lets reach a model.
 * So each entry is added in its own pull request, reviewed by a code owner
 * of src/lib/gui/ against ADR-007 decisions 6 and 7, and that commit also
 * sets the mark on the view or watcher. Removing an entry removes the mark
 * in the same commit, or the contribution stops registering.
 *
 * A view's entry pins what was reviewed (ADR-007 decision 8): its declared
 * keys, its ext's schema id and the key paths of its ext schema
 * (extKeyPaths in host/server/contribution-schema.ts). The contribution
 * check refuses a marked view whose declaration differs from its entry, so
 * widening a listed view needs an edit here, reviewed like a new entry.
 * Write an entry's values literally, never imported from the view's plugin,
 * or the check would compare the view with itself. The entry also names the
 * link ids the view may hand an assistant and the ext paths an assistant
 * never receives, which the read interface (host/server/assistant-read.ts)
 * applies on every read. A watcher's entry pins only its id: a signal's
 * fields are fixed by the contract (SignalOut in ./surface.ts).
 *
 * ADR-007's first list is the view `metering.site-day`, the watcher
 * `metering.connection`, the investigation view (`operations.investigation`,
 * A3-5), and the tenant views `tenant.home`, `tenant.usage-month` and
 * `tenant.usage-day` (decision 10, read only by the tenant's own agent
 * client); A1's, A3's and #259 D2's pull requests add them, one entry each.
 * Site checks' `checks.runs` and `checks.run` (#525) were added after it,
 * in their own pull request, against decisions 6 and 7.
 */

/**
 * What a view's entry pins: its `declares.keys`, in any order, and its ext's
 * schema id with every key path of its zod schema, or null for a view with
 * no ext.
 */
export type ViewDeclaration = {
  keys: readonly string[];
  ext: { schema: string; paths: readonly string[] } | null;
};

/**
 * Set on an entry only once its view or watcher may be served to an agent
 * client, the person's own assistant reading MGM over HTTP through the
 * assistant bridge (GET /api/gui/view and GET /api/gui/signals, read
 * through agentView and agentSignals in host/server/agent-read.ts after the
 * assistant gate in host/server/agent.ts). An agent client's token runs as the database role
 * mgm_agent, which reads only what a migration grants it, so this is set in
 * the pull request that makes the loader or watcher read under that role
 * only what is granted, with the grants, policy twins and agent-token test
 * ADR-008 decisions 7 and 8 name, or read the rest on the server after the
 * getUser()-backed check. Without it the entry serves only the in-process
 * read interface in the person's own session (A3), and an agent client is
 * refused the view as not listed, never runs the watcher, and is not told of
 * either by the agent listing (GET /api/gui/agent/places).
 */
type AgentClient = { agentClient?: true };

export type AssistantRead =
  | ({ kind: "watcher"; id: string } & AgentClient)
  | ({
      kind: "view";
      id: string;
      declares: ViewDeclaration;
      /**
       * The only link ids the view may hand an assistant, each starting with
       * its plugin's alias. Any other link is dropped from the answer and
       * logged by id, not recorded in it, since whether a link is there can
       * depend on the data. Allowed by enumeration, so a link the view gains
       * later stays out until it is listed here.
       */
      links: readonly string[];
      /**
       * Ext paths an assistant never receives, each pinned in
       * `declares.ext.paths` and nullable, or else optional, wherever the
       * schema has it. Each is set to null, or removed, on every read, and
       * named in the answer's `withheld` whether or not it held anything.
       */
      withhold?: { ext: readonly string[] };
    } & AgentClient);

export const ASSISTANT_READS: readonly AssistantRead[] = [
  /*
   * The Operations day (#133 A1-2), on ADR-007's first list with its
   * condition: `billing.savings`, its attached section, is withheld (the
   * read interface withholds every unlisted attached view), and so is the
   * time zone notice, whose text holds the microgrid's free-text country
   * (src/lib/timezone/nudge.ts). The notice reaches the model only as
   * `timezoneNotice` in the ext, withheld below, and through the
   * `metering.set-timezone` link, which `links` leaves out.
   *
   * The in-process read interface
   * (src/lib/gui/host/server/assistant-read.ts) applies this entry, and
   * reads in the operator's own session as `authenticated`. GET
   * /api/gui/view serves an agent client only through the same interface
   * (agentView in src/lib/gui/host/server/agent-read.ts), so `withhold.ext` and
   * `links` hold there too, and only for an entry with `agentClient`, which
   * this one does not set. ADR-008 decisions 7 and 8, as PR #315 words them,
   * tie the agent role's conditions to serving the view to an agent client,
   * not to the mark. So the pull request that sets `agentClient` here, or
   * otherwise first serves this view to an agent client, must also: have a
   * definer function return the house-meter ids in force for the microgrid and day
   * (checking user_can_access_microgrid for the caller), or have the view
   * say by name that house figures are not available to an assistant;
   * stop reading `devices.name`
   * (src/lib/metering/infrastructure/supabase-repository.ts, getManagedDevices)
   * and the microgrid's `address_country, lat, lng` (the loader's select in
   * src/lib/metering/surface/site-day.ts) under that role; stop reading the
   * microgrid's OpenEMS connection settings under it too
   * (getMicrogridEmsConfig in src/lib/openems/config.ts, reached through
   * resolveOpenEmsConfig in src/lib/metering/openems-provider.ts when no
   * MGM_OPENEMS_* setting is set, and the microgrids row read
   * getEmsSecretForMicrogrid makes before it decrypts), for example by
   * reading them on the server after the getUser()-backed check; and add the
   * grants, policy twins and agent-token test ADR-008 decision 7 names.
   */
  {
    kind: "view",
    id: "metering.site-day",
    declares: {
      keys: [
        "solar", "houses-evening", "battery-evening", "cuts", "cut-time", "lowest-soc", "soc-17",
        "lights-on", "evening-supply", "soc", "setup", "problem",
      ],
      ext: {
        schema: "metering.site-day@2",
        paths: [
          "chartEmpty", "chartLabel",
          "cuts", "cuts.end", "cuts.label", "cuts.start",
          "dark", "dark.end", "dark.label", "dark.start",
          "date", "dayEnd", "dayHref", "dayStart",
          "evening", "evening.end", "evening.label", "evening.start", "evening.supply",
          "eveningEmpty",
          "eveningHours", "eveningHours.battery", "eveningHours.battery_and_grid", "eveningHours.dark",
          "eveningHours.grid", "eveningHours.no_data",
          "eveningLabel", "eveningStart",
          "eveningTicks", "eveningTicks.at", "eveningTicks.label",
          "hourMarks", "hourMarks.at", "hourMarks.label",
          "legend", "legend.hours", "legend.label", "legend.supply",
          "message", "notes", "partial", "readUntil", "reason", "resolutionMinutes", "retry",
          "sources", "sources.battery", "sources.gridMeter", "sources.houses", "sources.load", "sources.pv",
          "state", "synthetic",
          "thresholds", "thresholds.gridPresentMinV", "thresholds.lowBatteryPct",
          "timezone", "timezoneNotice", "timezoneNotice.text", "timezoneNotice.title",
          "title", "today", "tone",
        ],
      },
    },
    links: [
      // The day navigation.
      "metering.day-previous",
      "metering.day-next",
      "metering.day-today",
      // The Setup pages: the microgrid's, and a problem's fix.
      "metering.microgrid-setup",
      "metering.edges",
      "metering.openems-backend",
    ],
    withhold: { ext: ["timezoneNotice"] },
  },
  /*
   * The connection watcher (#133 A1-3), on ADR-007's first list: each
   * microgrid of the organization whose last OpenEMS connection check
   * failed. The entry pins only the id, so what was reviewed is what its
   * signals carry, and the review is of the two files that write them
   * (src/lib/metering/surface/connection-signals.ts and
   * connection-signals-model.ts, which CODEOWNERS covers):
   *
   * - the title is the microgrid's name and one of four fixed sentences, one
   *   per failing status; the entity label is the same name (decision 6
   *   lets a microgrid's name reach a model);
   * - the one fact is the check's time, which MGM recorded, in the
   *   microgrid's IANA zone (an unsupported zone reads as UTC), and `at` is
   *   that time or the microgrid's creation;
   * - the href and ids come from the microgrid's id alone;
   * - the stored error text (`ems_last_discover_error`), the backend's
   *   address and user name and the microgrid's address are not selected,
   *   so no signal can carry them. If the loader's select gains a column or
   *   the copy gains a value from one, revisit this entry before it is
   *   served.
   *
   * The mark serves only the in-process read interface. GET
   * /api/gui/signals runs for an agent client only the watchers whose entry
   * sets `agentClient` (agentSignals in src/lib/gui/host/server/agent-read.ts),
   * and this one does not: its loader reads columns of microgrids that
   * mgm_agent is not granted (ems_type, ems_last_discover_status,
   * ems_last_discover_at, timezone, created_at). The pull request that sets
   * it decides those columns against ADR-007 decision 6, grants them, and
   * runs the watcher with an agent token (ADR-008 decision 7).
   */
  { kind: "watcher", id: "metering.connection" },
  /*
   * The investigation (#133 A3-5), on ADR-007's first list as decision 9's
   * stored evidence view: one stored investigation of a microgrid, at
   * `/microgrids/[id]/investigations/[operationId]`. It serves the stored
   * snapshot and result and reads nothing live, so a model sees exactly what
   * the result cites. The entry serves only the in-process read interface
   * (in the operator's own session, as `authenticated`) and does not set
   * `agentClient`; see the condition at the end of this comment.
   *
   * What was reviewed against ADR-007 decision 6, in the files CODEOWNERS now
   * covers (src/lib/operations/surface.ts and the model, ext, rows, names and
   * refusals files under src/lib/operations/surface/ that write what the view
   * emits):
   *
   * - The page's fields (INVESTIGATION_KEYS) are the status and failure code
   *   with fixed copy (src/lib/operations/copy.ts), the window's date and
   *   IANA zone, MGM's own start, end and capture times, each record's
   *   closed outcome, its size and, for a refusal, its closed reason in fixed
   *   copy, and a result's findings, causes and limits as fixed copy plus
   *   citations written as plain pointers over ids, codes and device ids.
   *   `entity.id` is the operation's id and the one link is the list.
   * - The page's trail, which the host (not the view) fills, is the names of
   *   the microgrid's community and the microgrid, each linking to its page,
   *   as `metering.site-day`'s title is the microgrid's name. Decision 6
   *   admits the names of the organization, community, microgrid and edges,
   *   so the trail is not stripped; an operator who names a microgrid after a
   *   person has put that name where decision 6 already lets it reach a model,
   *   and is not covered by this entry. "No name" below is about the view's
   *   own fields and ext paths. If decision 6 stops admitting those names,
   *   revisit this entry and the trail of every listed view together.
   * - The ext `operations.investigation@1` carries each stored snapshot's
   *   items as flat rows under the record's evidence id, and every string in
   *   it is a closed code, a date, an IANA zone name, an id of the kinds
   *   decision 6 lists (evidence, device, OpenEMS edge and component), or an
   *   RFC 6901 pointer over those (investigation-ext.ts): #255 § 4's closed
   *   string allowlist, which decision 6 makes the binding form for this
   *   view. No ext path holds a name, a tenant, an address, an EMS address or
   *   user, message text, or a staff user id.
   * - Staff user ids do not exist in the model at all. The capability reads
   *   whole rows but copies named columns only (toInvestigation and
   *   toEvidence, src/lib/operations/reader.ts), so an operation's
   *   `created_by` and `ended_by` and a record's `captured_by` never leave
   *   it; no field or ext path names one; and the pinned paths below are the
   *   proof, since the contribution check refuses the mark while the ext
   *   gains a path this entry lacks. So there is nothing for `withhold` to
   *   null: withholding is for a path that exists.
   * - Device ids, OpenEMS edge and component ids, and the tenant meters'
   *   counter readings (`records.rows.device`, `component`, `start`, `end`,
   *   `outcome`, `devices`, `edge`) stay, and are not withheld, on this
   *   evidence: decision 6 lists the ids of devices and OpenEMS edge and
   *   component ids and readings as allowed, and says a device is named by
   *   its id, never `devices.name`, which no path here holds; the view
   *   carries no tenant id, name, unit or link between a meter and a tenant
   *   (the evidence copies the meter's id as history and has no foreign key to
   *   tenants, evidence E6); and a result's citation of a meter is
   *   `<evidence id>#/items/meter_outcomes/<device id>`, so a model that
   *   could not see the device ids could not cite a meter at all, which the
   *   view exists to allow. A device id of a tenant's meter is still not a
   *   tenant: the reference check refuses an `entity` or `ref` of kind
   *   `device` or `tenant` anywhere outside the ext, and nothing here has
   *   one. Edge and component ids come from the database or a vendor and stay
   *   untrusted text in model context (decision 5); their shape is checked
   *   (OPENEMS_ID_PATTERN), their meaning is not.
   * - The unreadable-record and unreadable-result lines stay: they are
   *   fixed copy (UNREADABLE_RECORD, UNREADABLE_RESULT in
   *   investigation-model.ts) chosen by whether stored content parses, and
   *   they carry nothing of the content. Without them a record that does not
   *   parse would be shown as an empty one.
   * - Links: only the list (`operations.investigations-list`). The view
   *   emits no other, and `links` allows by enumeration, so one it gains
   *   later stays out until it is listed here.
   *
   * The ext's `omitted` says how many rows a record's cut for size left out
   * (fitToBudget in src/lib/operations/surface/investigation-rows.ts), so a
   * citation of a row that is not there is a read the answer says it could
   * not give, never an error.
   *
   * `agentClient` is not set: the loader reads `operations` and
   * `operation_evidence` through the capability with the caller's own client,
   * which for an agent client is `mgm_agent`, and that role is granted
   * nothing on either table (the repository also reads whole rows,
   * `select("*")`, in src/lib/operations/infrastructure/supabase-repository.ts).
   * The pull request that first serves this view to an agent client adds the
   * twin policies `TO mgm_agent`, SELECT by column without `created_by`,
   * `ended_by` and `captured_by`, the column lists those reads then need,
   * EXECUTE on `user_can_access_microgrid`, and the agent-token test (ADR-007
   * decision 3, ADR-008 decisions 7 and 8), and moves the lists in
   * agent_role.test.ts in the same commit.
   */
  {
    kind: "view",
    id: "operations.investigation",
    declares: {
      keys: [
        "status", "failure", "failure_note", "day", "zone", "zone_note", "started", "ended",
        "evidence_note", "evidence_outcome", "evidence_reason", "evidence_size", "evidence_captured",
        "result_note", "result_outcome", "escalation",
        "finding_none",
        "finding_dark_known_cut", "finding_dark_low_battery", "finding_no_data", "finding_meter_no_reading",
        "finding_meter_backwards", "finding_unreadable_timestamps", "finding_source_unreadable",
        "finding_meter_unreadable", "finding_refusal",
        "hypothesis_gateway_or_link_down", "hypothesis_meter_comms_loss",
        "hypothesis_meter_counter_reset_or_replaced", "hypothesis_gap_from_unreadable_timestamps",
        "unavailable",
      ],
      ext: {
        schema: "operations.investigation@1",
        paths: [
          "records",
          "records.by", "records.by.calc", "records.by.provider",
          "records.evidence",
          "records.omitted",
          "records.outcome",
          "records.params", "records.params.eveningStartH", "records.params.gridMinV", "records.params.lagMin",
          "records.params.lowBatPct", "records.params.meterTolMin",
          "records.rows",
          "records.rows.code", "records.rows.component", "records.rows.cutMin",
          "records.rows.darkInferredMin", "records.rows.darkMin",
          "records.rows.decidedBy", "records.rows.decidedBy.ptr", "records.rows.decidedBy.v",
          "records.rows.device", "records.rows.devices", "records.rows.dropped", "records.rows.edge",
          "records.rows.end", "records.rows.gridV", "records.rows.in", "records.rows.knownMin",
          "records.rows.lightsOnPct", "records.rows.metersLeftOut", "records.rows.min", "records.rows.noDataMin",
          "records.rows.outcome", "records.rows.ptr", "records.rows.ranges", "records.rows.reason",
          "records.rows.row",
          "records.rows.ruledOut",
          "records.rows.ruledOut.grid", "records.rows.ruledOut.grid.ptr", "records.rows.ruledOut.grid.v",
          "records.rows.ruledOut.soc", "records.rows.ruledOut.soc.ptr", "records.rows.ruledOut.soc.v",
          "records.rows.soc", "records.rows.start", "records.rows.status",
          "records.rows.tenantMetersEveningKwh", "records.rows.type", "records.rows.values",
          "records.state",
          "records.window", "records.window.bins", "records.window.date", "records.window.res",
          "records.window.t0", "records.window.tz", "records.window.zone", "records.window.zoneFallback",
          "units", "units.energy", "units.meter", "units.pct", "units.pos", "units.range", "units.soc",
          "units.v", "units.w",
        ],
      },
    },
    links: ["operations.investigations-list"],
  },
  /*
   * The tenant's home (#259 D2, #302), on ADR-007's first list with decision
   * 10's meaning: served only to an agent client signed in as that tenant,
   * for one of their own units, while the tenant app and the assistant are
   * both on for the unit's organization (dispatchTenantView in
   * src/lib/gui/host/server/view.ts), never to a staff member's assistant,
   * and never by the in-process read interface. What its fields carry
   * (src/lib/tenant-app/surface/home-model.ts, which CODEOWNERS covers):
   *
   * - `unit`, and the title and entity label: the unit label, else the
   *   tenant's display name, and the entity is the tenant's own id, the
   *   three things about a tenant decision 6 lets this view carry; both
   *   come from fn_tenant_home, never a read of `tenants`;
   * - `microgrid`: the microgrid's name, labelled "Site";
   * - `month` and `monthNote`: the unit's own summed kWh so far this month
   *   and what it leaves out, as the usage views show them;
   * - `meters`: the unit's primary consumption meters in force today, one
   *   list under this one key (decided on #302), each labelled by its
   *   component id and type, never by `devices.name`, which the repository
   *   does not select for an agent client
   *   (src/lib/tenant-app/infrastructure/supabase-repository.ts), and
   *   whether it is also another unit's primary today, never which unit.
   *
   * No ext and no links. The grants its loader needs under mgm_agent, the
   * twins of the tenant policies it reads and the RESTRICTIVE policies of
   * ADR-008 decision 8 are 20261130110000's, and an agent token signed in
   * as the tenant loads it in
   * src/app/api/gui/view/__tests__/tenant-home-agent.db.test.ts.
   */
  {
    kind: "view",
    id: "tenant.home",
    declares: { keys: ["unit", "microgrid", "month", "monthNote", "meters"], ext: null },
    links: [],
    agentClient: true,
  },
  /*
   * The tenant's month of use (#259 D2, #302), on ADR-007's first list with
   * decision 10's meaning, served as `tenant.home` is: only to an agent
   * client signed in as that tenant, for one of their own units, while the
   * tenant app and the assistant are both on for the unit's organization,
   * never to a staff member's assistant, and never by the in-process read
   * interface. What it carries (src/lib/tenant-app/surface/usage-model.ts
   * builds the model and ext, usage-ext.ts holds the ext's schema; CODEOWNERS
   * covers both):
   *
   * - the title (the month, "November 2026") and the subtitle, which starts
   *   with the unit label, else the tenant's display name, and adds MGM's
   *   fixed copy for why there are no figures or when kept ones were read;
   *   the entity is the tenant's own id with that label, the three things
   *   about a tenant decision 6 lets this view carry, from fn_tenant_home;
   * - rows of `date`, `usage` and `note`: each day of the month up to today,
   *   the unit's own summed kWh for it from its primary consumption meters,
   *   and fixed copy ("So far today", "No meter on this day", and the
   *   shared-use label, which says a meter is also another unit's primary,
   *   never which unit); the totals hold the month's sum and what it leaves
   *   out;
   * - the ext, `tenant.usage-month@1`: the month, the date today and the
   *   microgrid's IANA zone, each day's state, kWh, the same printed text
   *   and notes and a shade tier, the total, whether the figures are
   *   synthetic or an earlier read and when MGM read them, a problem as a
   *   closed code with its fixed copy, and same-origin /my/usage hrefs built
   *   from dates and, for a person with several units, the unit's own id.
   *
   * No meter appears in it, by id, component id or name: the usage source
   * reads the meters' edges and the microgrid's OpenEMS connection on the
   * server after composeTenantApp's getUser()-backed check
   * (src/lib/tenant-app/infrastructure/usage-source.ts), and none of it
   * reaches the model. No links (its navigation is in the ext) and nothing
   * withheld. Its loader reads under mgm_agent only what 20261130100000 and
   * 20261130110000 grant for `tenant.home`, whose month so far is the same
   * read, and an agent token signed in as the tenant loads it in
   * src/app/api/gui/view/__tests__/tenant-usage-month-agent.db.test.ts.
   */
  {
    kind: "view",
    id: "tenant.usage-month",
    declares: {
      keys: ["date", "usage", "note"],
      ext: {
        schema: "tenant.usage-month@1",
        paths: [
          "days", "days.date", "days.day", "days.href", "days.kwh", "days.note", "days.state", "days.text", "days.tier",
          "firstWeekday", "href", "month",
          "next", "next.href", "next.label", "next.month",
          "previous", "previous.href", "previous.label", "previous.month",
          "problem", "problem.kind", "problem.message", "problem.title",
          "readAt", "readAt.at", "readAt.label",
          "stale", "synthetic", "timezone", "title", "today",
          "total", "total.kwh", "total.note", "total.text", "total.withoutData",
        ],
      },
    },
    links: [],
    agentClient: true,
  },
  /*
   * The tenant's day of use (#259 D2, #302), on ADR-007's first list with
   * decision 10's meaning, served as `tenant.home` and `tenant.usage-month`
   * are: only to an agent client signed in as that tenant, for one of their
   * own units, while the tenant app and the assistant are both on for the
   * unit's organization, never to a staff member's assistant, and never by
   * the in-process read interface. What it carries (usage-model.ts builds
   * the model and ext, usage-ext.ts holds the ext's schema, both in
   * src/lib/tenant-app/surface/; CODEOWNERS covers both):
   *
   * - the title (the date, "Wednesday 18 November 2026") and the subtitle,
   *   which starts with the unit label, else the tenant's display name, and
   *   adds MGM's fixed copy for why there are no figures or when kept ones
   *   were read; the entity is the tenant's own id with that label, the
   *   three things about a tenant decision 6 lets this view carry, from
   *   fn_tenant_home;
   * - rows of `hour`, `usage` and `note`: each local hour of the day up to
   *   now, as a clock time in the microgrid's zone, the unit's own summed
   *   kWh for it from its primary consumption meters, and fixed copy ("So
   *   far", "Not read yet"); the totals hold the day's sum and what it
   *   leaves out, with the shared-use label, which says a meter is also
   *   another unit's primary, never which unit;
   * - the ext, `tenant.usage-day@1`: the date, the date today and the
   *   microgrid's IANA zone, how many of the unit's own meters were in
   *   force on the day (a count, never which), each hour's start, clock
   *   label, state, kWh and the same printed text and note, the total,
   *   whether the figures are synthetic or an earlier read and when MGM read
   *   them, a problem as a closed code with its fixed copy, and same-origin
   *   /my/usage hrefs built from dates and, for a person with several
   *   units, the unit's own id.
   *
   * No meter appears in it by id, component id or name: the usage source
   * reads the meters' edges and the microgrid's OpenEMS connection on the
   * server after composeTenantApp's getUser()-backed check
   * (src/lib/tenant-app/infrastructure/usage-source.ts), and none of it
   * reaches the model. No links (its navigation is in the ext) and nothing
   * withheld. Its loader makes the month's reads for one day, so it reads
   * under mgm_agent only what 20261130100000 and 20261130110000 grant, and
   * an agent token signed in as the tenant loads it in
   * src/app/api/gui/view/__tests__/tenant-usage-day-agent.db.test.ts.
   */
  {
    kind: "view",
    id: "tenant.usage-day",
    declares: {
      keys: ["hour", "usage", "note"],
      ext: {
        schema: "tenant.usage-day@1",
        paths: [
          "date", "hours", "hours.kwh", "hours.label", "hours.note", "hours.start", "hours.state", "hours.text",
          "href", "meters", "month", "month.href", "month.label", "month.month",
          "next", "next.date", "next.href", "next.label",
          "previous", "previous.date", "previous.href", "previous.label",
          "problem", "problem.kind", "problem.message", "problem.title",
          "readAt", "readAt.at", "readAt.label",
          "stale", "synthetic", "timezone", "title", "today",
          "total", "total.kwh", "total.note", "total.text", "total.withoutData",
        ],
      },
    },
    links: [],
    agentClient: true,
  },
  /*
   * A microgrid's site check runs (#525), at the runs page's path,
   * `/microgrids/[id]/checks`. Reviewed against ADR-007 decisions 6 and 7.
   * What its cells carry (src/lib/site-checks/views-model.ts, buildRunsModel,
   * which CODEOWNERS covers): each run named by its checklist and version,
   * the checklist's name and version, its state, MGM's own start and submit
   * times in the microgrid's zone, and its lines' counts per status from
   * fn_site_checks_run_counts. The checklist's name is the imported
   * checklist's text, which may reach a model.
   *
   * Withheld: a run's title, free text a staff member typed when starting
   * it, which may name a person or a place. It is never in a cell or a
   * row's entity label, only in the ext as `runs.title`, which this entry
   * withholds on every read; the loader does not select it for an agent
   * client, and mgm_agent is not granted it. If a title moves into a cell,
   * revisit this entry.
   *
   * No person: the loader reads no `started_by`, `submitted_by`,
   * `recorded_by` or `changed_by` (src/lib/site-checks/views.ts and listRuns
   * in read.ts), and mgm_agent is granted none of them. No photo. No links
   * (a row's href is the run's page, a page of this plugin), and the view's
   * one action, Start a run, is stripped by the read interface as every
   * action is.
   *
   * `agentClient` is set: 20261221120000 grants mgm_agent by column only
   * what this view's and `checks.run`'s loaders read for an agent client,
   * adds twins of the staff read policies, a RESTRICTIVE policy on each
   * table requiring both the assistant and Site checks on for the row's
   * organization, and EXECUTE on fn_site_checks_run_counts; an agent token
   * loads both views in src/app/api/gui/view/__tests__/site-checks.db.test.ts.
   */
  {
    kind: "view",
    id: "checks.runs",
    declares: {
      keys: [
        "run", "checklist", "version", "status", "started", "submitted",
        "open", "meets", "fails", "clarify", "not_applicable", "monitoring",
      ],
      ext: { schema: "checks.runs@1", paths: ["runs", "runs.run", "runs.title"] },
    },
    links: [],
    withhold: { ext: ["runs.title"] },
    agentClient: true,
  },
  /*
   * One site check run (#525), at the run page's path,
   * `/microgrids/[id]/checks/[runId]`. Reviewed against ADR-007 decisions
   * 6 and 7. What its cells carry (buildRunModel in
   * src/lib/site-checks/views-model.ts): each line's reference, section,
   * title, what to check and what to look for, from the imported checklist,
   * which may reach a model; its status, its reading with unit and its
   * limits; how many photos it has, a count only; and when it was recorded.
   * The view's title and entity label are the checklist and version, and the
   * subtitle the run's dates and counts.
   *
   * Withheld: the run's title (`title`) and each line's comment
   * (`lines.comment`), free text a staff member typed, which may name or
   * describe a person. Neither is ever in a cell, the view's title or an
   * entity label, only in the ext, and this entry withholds both on every
   * read. The loader does not select either for an agent client, and
   * mgm_agent is granted neither. The ext keeps each line's reference and
   * result id so a reader sees which lines had a comment withheld, never
   * what it said.
   *
   * Withheld too: each line's revision (`lines.revision`, #531). It names
   * nobody, but only a save uses it and an assistant records nothing, so
   * mgm_agent is not granted it and the loader does not select it for an
   * agent client. If an assistant comes to need it, that is a grant to
   * review against ADR-007.
   *
   * Never photos (ADR-013 decision 7): no photo, photo link or storage path
   * is in the view; the count is read from `check_photos` by id and result
   * id only, and mgm_agent is granted no `storage_path`, no storage object
   * and no route that signs a photo's address. No person: no
   * `recorded_by`, `started_by`, `submitted_by`, `changed_by` or `added_by`
   * is read or granted.
   *
   * No links; Submit the run and Record a line are stripped as every action
   * is. `agentClient` is set with `checks.runs`'s grants and test.
   */
  {
    kind: "view",
    id: "checks.run",
    declares: {
      keys: [
        "ref", "section", "line", "requirement", "look_for", "status", "reading", "limits", "photos",
        "recorded",
      ],
      ext: { schema: "checks.run@2", paths: ["lines", "lines.comment", "lines.ref", "lines.result", "lines.revision", "title"] },
    },
    links: [],
    withhold: { ext: ["lines.comment", "lines.revision", "title"] },
    agentClient: true,
  },
];
