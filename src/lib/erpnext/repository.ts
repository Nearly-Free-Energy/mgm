/**
 * repository.ts — persistence boundary for the ERPNext capability (RFC #494
 * § 4.3, § 14 amendment 10).
 *
 * The capability consumes ONLY these two interfaces; the Supabase
 * implementations live in `infrastructure/`.
 *
 *   - ErpnextRepository runs on the caller's own client: the connection and
 *     the mapping are read under their staff read policies, and a save is
 *     fn_erpnext_save_connection or fn_erpnext_save_mapping, each deciding
 *     its caller by auth.uid() and granted to authenticated alone.
 *   - ErpnextServiceStore runs on the service role, which only it may
 *     reach: it decrypts the connection's secret
 *     (fn_erpnext_connection_secret) and records a test's result
 *     (fn_erpnext_connection_verified), both granted to service_role alone.
 *     The capability calls it only after the composer authorized the person
 *     and the connection was read with the person's own client.
 */
import type { ErpnextConnectionRow, UserRoleRecord } from "@/lib/types/domain";
import type { LineShape, StoredMapping } from "./mapping";
import type { ErpnextDatabaseError } from "./refusals";

export type ErpnextScope = {
  organizationId: string;
  userId: string;
  roles: UserRoleRecord[];
};

/** A function's answer: its value, or the refusal it raised. */
export type ErpnextOutcome<T> = { data: T; error: null } | { data: null; error: ErpnextDatabaseError };

/** The columns of a connection the capability reads, never its secret. */
export type ErpnextConnectionRecord = Pick<
  ErpnextConnectionRow,
  "org_id" | "base_url" | "company" | "api_key" | "version" | "verified_at" | "verified_version"
>;

export type SaveConnectionValues = {
  baseUrl: string;
  company: string;
  apiKey: string;
  /** Null keeps the saved secret. */
  apiSecret: string | null;
};

/** A whole mapping to save; a list left empty removes every row of its kind. */
export type SaveMappingValues = {
  receivableAccount: string;
  incomeAccount: string;
  /** Null for none, as for every optional name below. */
  taxAccount: string | null;
  energyItem: string;
  serviceChargeItem: string | null;
  lineShape: LineShape;
  customerGroup: string | null;
  territory: string | null;
  customerContact: boolean;
  costCenters: readonly { microgridId: string; costCenter: string }[];
  tierItems: readonly { tier: number; item: string }[];
};

export interface ErpnextRepository {
  /** ERPNext's plugin state for the organization; throws when it cannot be read. */
  isPluginEnabled(organizationId: string): Promise<boolean>;
  /** The organization's connection, or null when none is saved or the caller may not read it. */
  readConnection(organizationId: string): Promise<ErpnextOutcome<ErpnextConnectionRecord | null>>;
  saveConnection(organizationId: string, values: SaveConnectionValues): Promise<ErpnextOutcome<ErpnextConnectionRecord>>;
  /** The organization's mapping, or null when none is saved or the caller may not read it. */
  readMapping(organizationId: string): Promise<ErpnextOutcome<StoredMapping | null>>;
  /** Saves the whole mapping; answers the version it now has, unchanged when nothing changed. */
  saveMapping(organizationId: string, values: SaveMappingValues): Promise<ErpnextOutcome<{ version: number }>>;
}

export interface ErpnextServiceStore {
  /**
   * The connection's decrypted secret, or null when the stored connection no
   * longer has this version, address and key.
   */
  readSecret(
    organizationId: string,
    connection: Pick<ErpnextConnectionRecord, "version" | "base_url" | "api_key">
  ): Promise<ErpnextOutcome<string | null>>;
  /** Records a test's result for the version tested, with the person who ran it as the actor. */
  recordVerification(
    organizationId: string,
    version: number,
    ok: boolean,
    actorUserId: string
  ): Promise<ErpnextOutcome<ErpnextConnectionRecord>>;
}
