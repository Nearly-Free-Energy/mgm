/**
 * Metering's site reader for Monitoring's scheduled check (RFC #454 § 4.1,
 * § 5.1, decision 6; ADR-011): the one service Metering provides into a
 * worker scope, and only into the `monitoring-evaluate` job's
 * (MeteringPlugin, ./compose.ts). Its one method reads a microgrid's present
 * values through the microgrid's provider (`MeteringProvider.readSiteNow`),
 * fresh and uncached.
 *
 * Privileged. A worker scope carries no person: its client is the job
 * route's service client, so the gate, the device and edge rows, the
 * microgrid's zone and the day's tenant meter links when the meters are read
 * (only while meter-voltage runs there: which meters are linked;
 * `getHouseMeterIds` selects device ids alone, never a tenant's id or
 * name), provider selection and the stored connection, whose credential the
 * provider decrypts, are all read on it, as the tenant app's usage source reads them
 * after its own authorization (src/lib/tenant-app/infrastructure/
 * usage-source.ts). What authorizes the read instead of a person:
 *
 *   - the route checked the scheduler's secret and holds a live lease of the
 *     job's worker (src/lib/runtime/worker-lease.ts);
 *   - the reader answers only for `microgridIds`, the microgrids
 *     fn_monitoring_due named for the scope's organization, which it took
 *     from the database for organizations with Monitoring on; the route
 *     takes no id from its request;
 *   - Metering's own plugin state for the organization is asked before any
 *     other read, with the same function the gate reads
 *     (mgm_plugin_enabled_for_org), and a microgrid of an organization with
 *     Metering off is not read (RFC § 4.9: skipped, not an outage).
 *
 * The full metering capability, which needs a person (`userId`, `roles`) and
 * reads under row-level security, is never provided into a worker scope. If
 * the reader ever takes a microgrid from anywhere but the job's own
 * database read, or is provided into another job's scope, revisit this, its
 * reason in src/lib/__tests__/service-role-session-check.test.ts and
 * getEmsSecretForMicrogrid's list of service-role callers
 * (src/lib/openems/config.ts).
 *
 * What it answers, never a vendor's text:
 *   - `read`: the present values, with the gateways and meters the read
 *     covered (the meters: the house meters the daily operations view reads
 *     for the microgrid's day, pickSiteNowSources; none when the caller
 *     asked for no meters or their links could not be read);
 *   - `unreadable`: the source could not be read at all (refused,
 *     unreachable, timed out on its own deadline): a `gateway-offline` input,
 *     the backend's outage, never a failed run (RFC § 5.1);
 *   - `skipped`: nothing to judge, and no outage: Metering is off, the
 *     source has no present read, the microgrid's source is not configured,
 *     or the microgrid is not one the run took;
 *   - `failed`: MGM's own reads failed, or the caller's signal (the job's
 *     time bound) ended the read, so nothing about the site is known. A
 *     failed read of the meters' zone or links is not one: it costs only the
 *     meters (meterLinks).
 *
 * "Not configured" is only a microgrid with no connection set up, and it is
 * decided on a positive list: a METERING_CONFIGURATION refusal is `skipped`
 * only when its details carry a MeteringErrorReason (./errors.ts), which only
 * its source gives:
 *   - `no_connection`, answered `not_configured`: no provider claims the
 *     microgrid (MeteringProviderFactories.select,
 *     src/lib/runtime/services.ts), the OpenEMS provider finds no stored
 *     connection (notConfigured in ./openems-provider.ts), or the OpenEMS
 *     client says OPENEMS_NOT_CONFIGURED;
 *   - `no_present_values`, answered `unsupported`: the fixture provider
 *     registered without present values (./fixture-provider.ts).
 * Every other configuration refusal is `failed`: a stored connection MGM
 * cannot use (a backend URL or Keycloak token endpoint it refuses,
 * OPENEMS_INVALID_BACKEND_URL; a failed read or decryption of the stored
 * connection, OPENEMS_INVALID_CONFIG), providers that cannot be chosen
 * between, or a microgrid mixing synthetic and real edges. That is MGM
 * unable to check a site someone set up, so the run fails and the workers
 * view shows it, never a quietly skipped site. A new configuration error is
 * therefore `failed` unless its source gives it a reason; if a source comes
 * to give one, or one is added to MeteringErrorReason, revisit
 * skippedFor.
 *
 * Every step before the provider's read (Metering's state, the devices, the
 * edges, the meters' links, provider selection) runs against the caller's
 * signal too: none of them takes a signal, so each is raced against it, and
 * an expired signal answers `time_bound` without waiting for the step. The
 * request left behind finishes or fails on its own and changes nothing: the
 * reader has answered.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import type { MeteringProviderFactories } from "@/lib/runtime/services";
import { dayKeyInZone } from "@/lib/timezone/day-key";
import { pickSiteNowSources } from "./capability";
import { MeteringError, meteringErrorReason } from "./errors";
import type { MeteringRepository } from "./repository";
import { resolveSiteZone } from "./site-zone";
import type { SiteNow } from "./types";

/**
 * `gatewayEdgeIds` and `meterDeviceIds` are what the read covered, by MGM
 * id, answered for an unreadable source too, so a covered subject is
 * judged (as no data) whether or not the source answered.
 */
export type SiteNowRead =
  | { status: "read"; gatewayEdgeIds: string[]; meterDeviceIds: string[]; site: SiteNow }
  | { status: "unreadable"; gatewayEdgeIds: string[]; meterDeviceIds: string[] }
  | { status: "skipped"; reason: "metering_off" | "unsupported" | "not_configured" | "not_in_run" }
  | { status: "failed"; reason: "unavailable" | "time_bound" };

export type SiteNowReadOptions = {
  signal?: AbortSignal;
  /**
   * Whether to read the tenants' meters: the microgrid's zone, the day's
   * tenant meter links and the meters' voltages. The job passes whether
   * meter-voltage, their only reader, runs on the microgrid
   * (meterDetectorRuns in src/lib/monitoring/rules-on.ts, detectorRuns of
   * each detector that judges meters); false reads none of them and answers
   * no meters. Omitted, they are read.
   */
  meters?: boolean;
};

export interface MeteringSiteReader {
  /** A microgrid's present values; never throws. */
  readSiteNow(microgridId: string, options?: SiteNowReadOptions): Promise<SiteNowRead>;
}

type EdgeRow = { id: string; openems_edge_id: string | null };

/** What a step raced against an expired signal rejects with. */
const TIME_BOUND = Symbol("time_bound");

/** `work`, or a rejection with TIME_BOUND as soon as `signal` ends, whichever comes first. */
function bySignal<T>(work: PromiseLike<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return Promise.resolve(work);
  if (signal.aborted) return Promise.reject(TIME_BOUND);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(TIME_BOUND);
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(work).then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

/**
 * The skip a provider's refusal stands for, or null when it is a failure:
 * only a configuration refusal whose source gave it a reason (see the header).
 */
function skippedFor(error: unknown): SiteNowRead | null {
  if (!(error instanceof MeteringError) || error.code !== "METERING_CONFIGURATION") return null;
  switch (meteringErrorReason(error)) {
    case "no_connection":
      return { status: "skipped", reason: "not_configured" };
    case "no_present_values":
      return { status: "skipped", reason: "unsupported" };
    default:
      return null;
  }
}

/** A failure logged by name and code only: a backend's or database's text can name its URL. */
function logFailure(step: string, error: unknown): void {
  console.error("[metering] site read failed", {
    step,
    code: error instanceof MeteringError ? error.code : error instanceof Error ? error.name : typeof error,
  });
}

export function createMeteringSiteReader(options: {
  /** The job route's service client (a worker scope's `request.supabase`). */
  client: SupabaseClient;
  /** The scope's organization. */
  organizationId: string;
  /** The microgrids the run took for that organization; the reader answers for no other. */
  microgridIds: readonly string[];
  /** The root registry, ctx.meteringProviders. */
  providers: MeteringProviderFactories;
  /**
   * Metering's repository on the same client, for the microgrid's devices,
   * its zone and the meters linked to a tenant on its day of the read.
   */
  repository: Pick<MeteringRepository, "getManagedDevices" | "getMicrogridTimezone" | "getHouseMeterIds">;
}): MeteringSiteReader {
  const { client, organizationId, providers, repository } = options;
  const allowed = new Set(options.microgridIds);

  /**
   * The house meters as the daily operations view chooses them for the
   * microgrid's own day (pickSiteNowSources): the links read are device ids
   * only, and only the meters' ids leave the reader. A failed read of the
   * zone or the links is meter-voltage's alone: it is logged and answered as
   * no meters, so the rest of the site (gateways, grid, battery) is still
   * read and judged, and meter-voltage judges its stored meters as no data
   * (src/lib/monitoring/evaluate.ts carries an open meter that is not
   * covered). The job's time bound still ends the whole read.
   */
  async function meterLinks(microgridId: string, signal: AbortSignal | undefined): Promise<string[]> {
    try {
      const { timezone } = resolveSiteZone(await bySignal(repository.getMicrogridTimezone(microgridId), signal));
      return await bySignal(repository.getHouseMeterIds(microgridId, dayKeyInZone(Date.now(), timezone)), signal);
    } catch (error) {
      if (error === TIME_BOUND) throw error;
      logFailure("meter_links", error);
      return [];
    }
  }

  return {
    async readSiteNow(microgridId, readOptions = {}) {
      const { signal, meters: readMeters = true } = readOptions;
      if (!allowed.has(microgridId)) return { status: "skipped", reason: "not_in_run" };
      if (signal?.aborted) return { status: "failed", reason: "time_bound" };

      let enabled: boolean;
      try {
        enabled = await bySignal(isPluginEnabledForOrg(client, organizationId, "metering"), signal);
      } catch (error) {
        if (error === TIME_BOUND) return { status: "failed", reason: "time_bound" };
        logFailure("gate", error);
        return { status: "failed", reason: "unavailable" };
      }
      if (!enabled) return { status: "skipped", reason: "metering_off" };

      let gatewayEdgeIds: string[];
      let meterDeviceIds: string[];
      let read: (signal: AbortSignal | undefined) => Promise<SiteNow>;
      try {
        const devices = await bySignal(repository.getManagedDevices(microgridId), signal);
        const edges = await bySignal(client.from("edges").select("id, openems_edge_id").eq("microgrid_id", microgridId), signal);
        if (edges.error) throw new MeteringError("edges read failed", "METERING_UNAVAILABLE", 503);
        const houseMeterIds = readMeters ? await meterLinks(microgridId, signal) : [];
        const sources = pickSiteNowSources(
          devices,
          ((edges.data ?? []) as EdgeRow[]).map((row) => ({ id: row.id, openemsEdgeId: row.openems_edge_id ?? "" })),
          houseMeterIds
        );
        gatewayEdgeIds = sources.gateways.map((gateway) => gateway.edgeId);
        meterDeviceIds = sources.meters.map((meter) => meter.id);
        const name = await bySignal(providers.select(client, microgridId), signal);
        const provider = providers.create(name, client);
        if (!provider.readSiteNow) return { status: "skipped", reason: "unsupported" };
        read = (s) => provider.readSiteNow!({ microgridId, sources, ...(s ? { signal: s } : {}) });
      } catch (error) {
        if (error === TIME_BOUND) return { status: "failed", reason: "time_bound" };
        const skipped = skippedFor(error);
        if (skipped) return skipped;
        logFailure("sources", error);
        return { status: "failed", reason: "unavailable" };
      }

      try {
        return { status: "read", gatewayEdgeIds, meterDeviceIds, site: await read(signal) };
      } catch (error) {
        if (signal?.aborted) return { status: "failed", reason: "time_bound" };
        const skipped = skippedFor(error);
        if (skipped) return skipped;
        if (error instanceof MeteringError && error.code === "METERING_CONFIGURATION") {
          logFailure("configuration", error);
          return { status: "failed", reason: "unavailable" };
        }
        logFailure("read", error);
        return { status: "unreadable", gatewayEdgeIds, meterDeviceIds };
      }
    },
  };
}
