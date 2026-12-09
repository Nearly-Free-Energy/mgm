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
        enabled = await isPluginEnabledForOrg(client, organizationId, "metering");
      } catch (error) {
        logFailure("gate", error);
        return { status: "failed", reason: "unavailable" };
      }
      if (!enabled) return { status: "skipped", reason: "metering_off" };

      let gatewayEdgeIds: string[];
      let read: (signal: AbortSignal | undefined) => Promise<SiteNow>;
      try {
        const devices = await repository.getManagedDevices(microgridId);
        const edges = await client.from("edges").select("id, openems_edge_id").eq("microgrid_id", microgridId);
        if (edges.error) throw new MeteringError("edges read failed", "METERING_UNAVAILABLE", 503);
        const sources = pickSiteNowSources(
          devices,
          ((edges.data ?? []) as EdgeRow[]).map((row) => ({ id: row.id, openemsEdgeId: row.openems_edge_id ?? "" }))
        );
        gatewayEdgeIds = sources.gateways.map((gateway) => gateway.edgeId);
        const name = await providers.select(client, microgridId);
        const provider = providers.create(name, client);
        if (!provider.readSiteNow) return { status: "skipped", reason: "unsupported" };
        read = (s) => provider.readSiteNow!({ microgridId, sources, ...(s ? { signal: s } : {}) });
      } catch (error) {
        if (error instanceof MeteringError && error.code === "METERING_CONFIGURATION") {
          return { status: "skipped", reason: "not_configured" };
        }
        logFailure("sources", error);
        return { status: "failed", reason: "unavailable" };
      }

      try {
        return { status: "read", gatewayEdgeIds, site: await read(signal) };
      } catch (error) {
        if (signal?.aborted) return { status: "failed", reason: "time_bound" };
        if (error instanceof MeteringError && error.code === "METERING_CONFIGURATION") {
          return { status: "skipped", reason: "not_configured" };
        }
        logFailure("read", error);
        return { status: "unreadable", gatewayEdgeIds };
      }
    },
  };
}
