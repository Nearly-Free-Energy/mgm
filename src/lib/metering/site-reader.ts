/**
 * Metering's site reader for Monitoring's scheduled check (RFC #454 § 4.1,
 * § 5.1, decision 6; ADR-011): the one service Metering provides into a
 * worker scope, and only into the `monitoring-evaluate` job's
 * (MeteringPlugin, ./compose.ts). Its one method reads a microgrid's present
 * values through the microgrid's provider (`MeteringProvider.readSiteNow`),
 * fresh and uncached.
 *
 * Privileged. A worker scope carries no person: its client is the job
 * route's service client, so the gate, the device and edge rows, provider
 * selection and the stored connection, whose credential the provider
 * decrypts, are all read on it, as the tenant app's usage source reads them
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
 *   - `read`: the present values, with the gateways the read covered;
 *   - `unreadable`: the source could not be read at all (refused,
 *     unreachable, timed out on its own deadline): a `gateway-offline` input,
 *     the backend's outage, never a failed run (RFC § 5.1);
 *   - `skipped`: nothing to judge, and no outage: Metering is off, the
 *     source has no present read, the microgrid's source is not configured,
 *     or the microgrid is not one the run took;
 *   - `failed`: MGM's own reads failed, or the caller's signal (the job's
 *     time bound) ended the read, so nothing about the site is known.
 *
 * "Not configured" is only a microgrid with no connection set up. The
 * OpenEMS configuration read reports its own failed database read, a failed
 * secret authorization or decryption as OPENEMS_INVALID_CONFIG, which the
 * provider passes on as METERING_CONFIGURATION with that code as
 * `openemsCode` (historyReadError in ./openems-provider.ts); that is MGM's
 * own failure, so it is `failed`, never a skipped site. The other shapes that
 * code names (a stored connection missing its URL or AWS fields) are refused
 * by the microgrids table's CHECKs. If the configuration read comes to tell
 * its failures apart by code, or a provider other than OpenEMS reports one,
 * revisit isMissingConfiguration.
 *
 * Every step before the provider's read (Metering's state, the devices, the
 * edges, provider selection) runs against the caller's signal too: none of
 * them takes a signal, so each is raced against it, and an expired signal
 * answers `time_bound` without waiting for the step. The request left behind
 * finishes or fails on its own and changes nothing: the reader has answered.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import type { MeteringProviderFactories } from "@/lib/runtime/services";
import { pickSiteNowSources } from "./capability";
import { MeteringError } from "./errors";
import type { MeteringRepository } from "./repository";
import type { SiteNow } from "./types";

export type SiteNowRead =
  | { status: "read"; gatewayEdgeIds: string[]; site: SiteNow }
  | { status: "unreadable"; gatewayEdgeIds: string[] }
  | { status: "skipped"; reason: "metering_off" | "unsupported" | "not_configured" | "not_in_run" }
  | { status: "failed"; reason: "unavailable" | "time_bound" };

export interface MeteringSiteReader {
  /** A microgrid's present values; never throws. */
  readSiteNow(microgridId: string, options?: { signal?: AbortSignal }): Promise<SiteNowRead>;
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
 * A provider's answer that the microgrid has no connection set up, as against
 * MGM failing to read the one it has (see the header).
 */
function isMissingConfiguration(error: unknown): boolean {
  if (!(error instanceof MeteringError) || error.code !== "METERING_CONFIGURATION") return false;
  const details = error.details as { openemsCode?: unknown } | undefined;
  return details?.openemsCode !== "OPENEMS_INVALID_CONFIG";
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
  /** Metering's repository on the same client, for the microgrid's devices. */
  repository: Pick<MeteringRepository, "getManagedDevices">;
}): MeteringSiteReader {
  const { client, organizationId, providers, repository } = options;
  const allowed = new Set(options.microgridIds);

  return {
    async readSiteNow(microgridId, readOptions = {}) {
      const { signal } = readOptions;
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
      let read: (signal: AbortSignal | undefined) => Promise<SiteNow>;
      try {
        const devices = await bySignal(repository.getManagedDevices(microgridId), signal);
        const edges = await bySignal(client.from("edges").select("id, openems_edge_id").eq("microgrid_id", microgridId), signal);
        if (edges.error) throw new MeteringError("edges read failed", "METERING_UNAVAILABLE", 503);
        const sources = pickSiteNowSources(
          devices,
          ((edges.data ?? []) as EdgeRow[]).map((row) => ({ id: row.id, openemsEdgeId: row.openems_edge_id ?? "" }))
        );
        gatewayEdgeIds = sources.gateways.map((gateway) => gateway.edgeId);
        const name = await bySignal(providers.select(client, microgridId), signal);
        const provider = providers.create(name, client);
        if (!provider.readSiteNow) return { status: "skipped", reason: "unsupported" };
        read = (s) => provider.readSiteNow!({ microgridId, sources, ...(s ? { signal: s } : {}) });
      } catch (error) {
        if (error === TIME_BOUND) return { status: "failed", reason: "time_bound" };
        if (isMissingConfiguration(error)) return { status: "skipped", reason: "not_configured" };
        logFailure("sources", error);
        return { status: "failed", reason: "unavailable" };
      }

      try {
        return { status: "read", gatewayEdgeIds, site: await read(signal) };
      } catch (error) {
        if (signal?.aborted) return { status: "failed", reason: "time_bound" };
        if (isMissingConfiguration(error)) return { status: "skipped", reason: "not_configured" };
        if (error instanceof MeteringError && error.code === "METERING_CONFIGURATION") {
          logFailure("configuration", error);
          return { status: "failed", reason: "unavailable" };
        }
        logFailure("read", error);
        return { status: "unreadable", gatewayEdgeIds };
      }
    },
  };
}
