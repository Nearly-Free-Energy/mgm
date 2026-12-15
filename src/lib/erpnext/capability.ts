/**
 * The ERPNext capability for one organization-scoped request (RFC #494
 * § 4.3, § 5.1, § 14 amendment 10; the decisions of 14 December 2026 on
 * #494). What a signed-in staff member does with the plugin today: save the
 * organization's connection to its books, and test it.
 *
 * Saving runs on the caller's own client: fn_erpnext_save_connection
 * decides its caller by auth.uid() and checks access, the plugin and its
 * arguments itself. Testing reads the connection on the caller's own
 * client, then, through the service store (./repository.ts), decrypts the
 * secret bound to what it read, calls the books (./connection-test.ts) and
 * records the result for the version it read, with the caller as the
 * actor. The capability re-reads the plugin state before each write, with
 * the gate's codes and copy, as the Notifying capability does, so a plugin
 * turned off since composition refuses exactly as the gate would.
 *
 * Nothing the books said in words leaves it: a test answers closed codes
 * (./connection-test.ts, ./errors.ts) and what it recorded, and anything
 * else a test throws is logged by its name alone and answered as the fixed
 * 503 `erpnext_test_unavailable` (./refusals.ts).
 */
import { ErpnextClient, type ErpnextConnection } from "./client";
import {
  runConnectionTest,
  verificationOf,
  type ConnectionFinding,
  type ConnectionTestClient,
} from "./connection-test";
import type { ErpnextErrorCode } from "./errors";
import {
  erpnextDisabled,
  erpnextFailure,
  erpnextGateUnavailable,
  erpnextRefusal,
  erpnextTestUnavailable,
  type ErpnextFailure,
  type ErpnextResult,
} from "./refusals";
import type {
  ErpnextConnectionRecord,
  ErpnextRepository,
  ErpnextScope,
  ErpnextServiceStore,
} from "./repository";
import type { SaveConnectionInput } from "./schemas";
import { MGM_INVOICE_SERIES } from "./source-id";

/**
 * The longest a test spends calling the books, its four calls together,
 * and each call's own limit. The test route's maxDuration (30 seconds,
 * src/app/api/organizations/[id]/erpnext/test/route.ts) must stay above
 * the deadline plus the database reads and the record that follow it; its
 * route.test.ts pins that. If either changes, revisit the other.
 */
export const TEST_DEADLINE_MS = 20_000;
export const TEST_CALL_TIMEOUT_MS = 8_000;

/** A saved connection as the capability hands it out: never the secret. */
export type ConnectionSummary = {
  baseUrl: string;
  company: string;
  version: number;
  verified: boolean;
};

/** What a completed test answers. */
export type ConnectionTestAnswer = {
  /** Signed in and found the books set up for MGM. */
  passed: boolean;
  /** Setup gaps, as closed codes. */
  findings: ConnectionFinding[];
  /** The books' error the test stopped at, as a closed code. */
  error: ErpnextErrorCode | null;
  /**
   * What was recorded for the version tested: true verified, false
   * unverified, null left as it was (connection-test.ts verificationOf).
   */
  recorded: boolean | null;
};

export interface ErpnextCapabilityContract {
  saveConnection(input: SaveConnectionInput): Promise<ErpnextResult<ConnectionSummary>>;
  /**
   * Tests the saved connection and records the result. A write: it changes
   * whether the connection is verified, so it asks the plugin first.
   */
  testConnection(): Promise<ErpnextResult<ConnectionTestAnswer>>;
}

export type ErpnextClientFactory = (connection: ErpnextConnection, timeoutMs: number) => ConnectionTestClient;

const defaultClientFactory: ErpnextClientFactory = (connection, timeoutMs) =>
  new ErpnextClient(connection, { timeoutMs });

function summary(row: ErpnextConnectionRecord): ConnectionSummary {
  return {
    baseUrl: row.base_url,
    company: row.company,
    version: row.version,
    verified: row.verified_version !== null && row.verified_version === row.version,
  };
}

function inactive(): ErpnextFailure {
  return erpnextFailure({
    status: 500,
    code: "erpnext_scope_disposed",
    message: "This request's ERPNext capability has ended.",
  });
}

function notConnected(): ErpnextFailure {
  return erpnextRefusal({ details: "erpnext_not_connected", message: "no connection" });
}

function changed(): ErpnextFailure {
  return erpnextRefusal({ details: "erpnext_connection_changed", message: "connection changed" });
}

export class ErpnextCapability implements ErpnextCapabilityContract {
  constructor(
    private readonly repo: ErpnextRepository,
    private readonly service: ErpnextServiceStore,
    private readonly scope: ErpnextScope,
    private readonly isActive: () => boolean,
    private readonly makeClient: ErpnextClientFactory = defaultClientFactory
  ) {}

  private async requirePlugin(): Promise<ErpnextFailure | null> {
    let enabled: boolean;
    try {
      enabled = await this.repo.isPluginEnabled(this.scope.organizationId);
    } catch {
      return erpnextGateUnavailable();
    }
    return enabled ? null : erpnextDisabled();
  }

  async saveConnection(input: SaveConnectionInput): Promise<ErpnextResult<ConnectionSummary>> {
    if (!this.isActive()) return inactive();
    const gated = await this.requirePlugin();
    if (gated) return gated;
    // A blank secret is one the person did not type: keep the saved one.
    const apiSecret = input.api_secret === undefined || input.api_secret === "" ? null : input.api_secret;
    const saved = await this.repo.saveConnection(this.scope.organizationId, {
      baseUrl: input.base_url,
      company: input.company,
      apiKey: input.api_key,
      apiSecret,
    });
    if (saved.error) return erpnextRefusal(saved.error);
    return { ok: true, data: summary(saved.data) };
  }

  async testConnection(): Promise<ErpnextResult<ConnectionTestAnswer>> {
    if (!this.isActive()) return inactive();
    const gated = await this.requirePlugin();
    if (gated) return gated;
    try {
      return await this.runTest();
    } catch (error) {
      // Only the error's name, as composeErpnext logs: what threw (the
      // service client's setup, a bug in a step) can carry text that is
      // not the caller's to read, the connection's address included.
      console.error("MGM erpnext connection test failed", {
        name: error instanceof Error ? error.name : typeof error,
      });
      return erpnextTestUnavailable();
    }
  }

  private async runTest(): Promise<ErpnextResult<ConnectionTestAnswer>> {
    // 1. The connection, read as the person, under the staff read policy.
    const read = await this.repo.readConnection(this.scope.organizationId);
    if (read.error) return erpnextRefusal(read.error);
    if (!read.data) return notConnected();
    const connection = read.data;

    // 2. Its secret, on the service role, for exactly what was read.
    const secret = await this.service.readSecret(this.scope.organizationId, connection);
    if (secret.error) return erpnextRefusal(secret.error);
    if (secret.data === null) return changed();

    // 3. The books, read only, within the test's deadline.
    const client = this.makeClient(
      { baseUrl: connection.base_url, apiKey: connection.api_key, apiSecret: secret.data },
      TEST_CALL_TIMEOUT_MS
    );
    const result = await runConnectionTest(client, {
      company: connection.company,
      invoiceSeries: MGM_INVOICE_SERIES,
      signal: AbortSignal.timeout(TEST_DEADLINE_MS),
    });

    // 4. The result, for the version read, unless it says nothing certain
    //    (verificationOf says why a passing failure records nothing).
    const ok = verificationOf(result);
    if (ok !== null) {
      const recorded = await this.service.recordVerification(
        this.scope.organizationId,
        connection.version,
        ok,
        this.scope.userId
      );
      if (recorded.error) return erpnextRefusal(recorded.error);
    }
    return {
      ok: true,
      data: {
        passed: !result.error && result.findings.length === 0,
        findings: result.findings,
        error: result.error?.code ?? null,
        recorded: ok,
      },
    };
  }
}
