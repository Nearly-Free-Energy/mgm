/**
 * The ERPNext capability for one organization-scoped request (RFC #494
 * § 4.3, § 5.1, § 14 amendment 10; the decisions of 14 December 2026 on
 * #494). What a signed-in staff member does with the plugin today: save the
 * organization's connection to its books, and test it; save the account
 * mapping; and read the lists the mapping is picked from.
 *
 * Saving runs on the caller's own client: fn_erpnext_save_connection and
 * fn_erpnext_save_mapping decide their caller by auth.uid() and check
 * access, the plugin and their arguments themselves. Testing reads the
 * connection and the mapping on the caller's own client, then, through the
 * service store (./repository.ts), decrypts the secret bound to what it
 * read, calls the books (./connection-test.ts, then ./mapping-check.ts)
 * and records the connection's result for the version it read, with the
 * caller as the actor. Reading the lists (./book-options.ts) opens the
 * books the same way and records nothing. The capability re-reads the
 * plugin state before each write, with the gate's codes and copy, as the
 * Notifying capability does, so a plugin turned off since composition
 * refuses exactly as the gate would.
 *
 * Nothing the books said in words leaves it: a test answers closed codes
 * (./connection-test.ts, ./mapping-check.ts, ./errors.ts) and what it
 * recorded, and the lists the books' own names of their records; anything
 * else a test throws is logged by its name alone and answered as the fixed
 * 503 `erpnext_test_unavailable` (./refusals.ts).
 */
import { listBookOptions, type BookOptionsResult } from "./book-options";
import { ErpnextClient, type ErpnextConnection } from "./client";
import {
  runConnectionTest,
  verificationOf,
  type ConnectionFinding,
  type ConnectionTestClient,
} from "./connection-test";
import type { ErpnextErrorCode } from "./errors";
import { checkMapping, type MappingFinding } from "./mapping-check";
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
  PostingCountOptions,
  PostingCounts,
  PostingPage,
  PostingPageQuery,
  PostingRecord,
  RetryAnswer,
  SetupConnectionRecord,
  SyncStateRecord,
} from "./repository";
import type { SaveConnectionInput, SaveMappingInput, SaveSelectionInput } from "./schemas";
import type { StoredMapping } from "./mapping";
import { MGM_INVOICE_SERIES } from "./source-id";

/**
 * The longest a test spends calling the books, its calls together (four
 * one after another for the connection, then up to six at once for the
 * mapping), and each call's own limit. The test route's maxDuration (30
 * seconds, src/app/api/organizations/[id]/erpnext/test/route.ts) must stay
 * above the deadline plus the database reads and the record that follow
 * it; its route.test.ts pins that. If either changes, revisit the other.
 */
export const TEST_DEADLINE_MS = 20_000;
export const TEST_CALL_TIMEOUT_MS = 8_000;

/**
 * The longest reading the option lists spends calling the books, its eight
 * calls at once, each with TEST_CALL_TIMEOUT_MS. The mapping page's loader
 * reads them (erpnext.mapping, ./surface/mapping.ts), within a page request
 * that also signs the person in, reads the database and renders, inside a
 * Vercel function's default 10 seconds (docs/releasing.md); if either
 * changes, revisit the other.
 */
export const OPTIONS_DEADLINE_MS = 7_000;

/** A saved connection as the capability hands it out: never the secret. */
export type ConnectionSummary = {
  baseUrl: string;
  company: string;
  version: number;
  verified: boolean;
};

/** A saved mapping as the capability hands back a save of it. */
export type MappingSummary = {
  version: number;
  costCenters: number;
  tierItems: number;
};

/**
 * What a test found of the mapping: `not_reached` when the connection did
 * not pass, so the mapping was not checked; `not_saved` when there is no
 * mapping to check; `checked` with what checkMapping found; `unavailable`
 * when the check stopped on something that is not the books' error (logged
 * by its name alone), after the connection's result was recorded.
 */
export type MappingTestAnswer = {
  state: "not_reached" | "not_saved" | "checked" | "unavailable";
  findings: MappingFinding[];
  error: ErpnextErrorCode | null;
};

/** What a completed test answers. */
export type ConnectionTestAnswer = {
  /**
   * Signed in, found the books set up for MGM and, where a mapping is
   * saved, found the books hold every record it names and can use it.
   */
  passed: boolean;
  /** Setup gaps, as closed codes. */
  findings: ConnectionFinding[];
  /** The books' error the test stopped at, as a closed code. */
  error: ErpnextErrorCode | null;
  /**
   * What was recorded for the version tested: true verified, false
   * unverified, null left as it was (connection-test.ts verificationOf).
   * The connection's part alone decides it: a mapping's findings do not
   * unverify a connection that works.
   */
  recorded: boolean | null;
  mapping: MappingTestAnswer;
};

/** What the setup page reads: the connection and its selection, the mapping, and the job's last run. */
export type ErpnextSetup = {
  connection: (SetupConnectionRecord & { verified: boolean }) | null;
  mapping: (StoredMapping & { changedAt: string | null }) | null;
  sync: SyncStateRecord | null;
};

/** A saved selection as the capability hands it back. */
export type SelectionSummary = {
  customersMode: "off" | "on";
  invoicesMode: "off" | "draft";
  cutoverDate: string | null;
};

export interface ErpnextCapabilityContract {
  /**
   * The reads of stored rows, each on the caller's own client under the
   * staff read policies, which ask no plugin: the setup and postings pages
   * read them while ERPNext is off too (composeErpnextReader, ./compose.ts,
   * hands out these four alone).
   */
  readSetup(): Promise<ErpnextResult<ErpnextSetup>>;
  listPostings(query: PostingPageQuery): Promise<ErpnextResult<PostingPage>>;
  countPostings(options?: PostingCountOptions): Promise<ErpnextResult<PostingCounts>>;
  getPosting(postingId: string): Promise<ErpnextResult<PostingRecord | null>>;
  saveConnection(input: SaveConnectionInput): Promise<ErpnextResult<ConnectionSummary>>;
  /**
   * Tests the saved connection and records the result. A write: it changes
   * whether the connection is verified, so it asks the plugin first.
   */
  testConnection(): Promise<ErpnextResult<ConnectionTestAnswer>>;
  saveMapping(input: SaveMappingInput): Promise<ErpnextResult<MappingSummary>>;
  /**
   * The lists a mapping is picked from, read live from the books. A read:
   * it records nothing. A failed call is answered in the data as its code,
   * as a test's is. The mapping page's loader calls it.
   */
  listBookOptions(): Promise<ErpnextResult<BookOptionsResult>>;
  /** Saves what MGM records in the books; the same selection again changes nothing. */
  saveSelection(input: SaveSelectionInput): Promise<ErpnextResult<SelectionSummary>>;
  /** Moves a posting that needs attention back to the job (fn_erpnext_retry_posting). */
  retryPosting(postingId: string): Promise<ErpnextResult<RetryAnswer>>;
}

/** The members composeErpnextReader hands out: reads alone. */
export type ErpnextReaderContract = Pick<ErpnextCapabilityContract, "readSetup" | "listPostings" | "countPostings" | "getPosting">;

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

/** An optional name as the database takes it: null for one left out or blank. */
function orNull(value: string | undefined): string | null {
  return value === undefined || value.trim() === "" ? null : value;
}

type OpenBooks = { connection: ErpnextConnectionRecord; client: ConnectionTestClient };

/**
 * The reads of stored rows, on the caller's own client. Shared by the
 * capability and by composeErpnextReader, which asks no plugin gate. Each
 * read passes the scope's organization, and the repository filters by it
 * (a super admin's read policy shows every organization).
 */
export class ErpnextReader implements ErpnextReaderContract {
  constructor(
    private readonly repo: ErpnextRepository,
    private readonly scope: Pick<ErpnextScope, "organizationId">,
    private readonly isActive: () => boolean
  ) {}

  async readSetup(): Promise<ErpnextResult<ErpnextSetup>> {
    if (!this.isActive()) return inactive();
    const org = this.scope.organizationId;
    const [connection, mapping, changedAt, sync] = await Promise.all([
      this.repo.readSetupConnection(org),
      this.repo.readMapping(org),
      this.repo.readMappingChangedAt(org),
      this.repo.readSyncState(org),
    ]);
    for (const read of [connection, mapping, changedAt, sync]) {
      if (read.error) return erpnextRefusal(read.error);
    }
    const row = connection.data;
    return {
      ok: true,
      data: {
        connection: row ? { ...row, verified: row.verified_version !== null && row.verified_version === row.version } : null,
        mapping: mapping.data ? { ...mapping.data, changedAt: changedAt.data } : null,
        sync: sync.data,
      },
    };
  }

  async listPostings(query: PostingPageQuery): Promise<ErpnextResult<PostingPage>> {
    if (!this.isActive()) return inactive();
    const read = await this.repo.listPostings(this.scope.organizationId, query);
    return read.error ? erpnextRefusal(read.error) : { ok: true, data: read.data };
  }

  async countPostings(options: PostingCountOptions = {}): Promise<ErpnextResult<PostingCounts>> {
    if (!this.isActive()) return inactive();
    const read = await this.repo.countPostings(this.scope.organizationId, options);
    return read.error ? erpnextRefusal(read.error) : { ok: true, data: read.data };
  }

  async getPosting(postingId: string): Promise<ErpnextResult<PostingRecord | null>> {
    if (!this.isActive()) return inactive();
    const read = await this.repo.getPosting(this.scope.organizationId, postingId);
    return read.error ? erpnextRefusal(read.error) : { ok: true, data: read.data };
  }
}

export class ErpnextCapability implements ErpnextCapabilityContract {
  private readonly reader: ErpnextReader;

  constructor(
    private readonly repo: ErpnextRepository,
    private readonly service: ErpnextServiceStore,
    private readonly scope: ErpnextScope,
    private readonly isActive: () => boolean,
    private readonly makeClient: ErpnextClientFactory = defaultClientFactory
  ) {
    this.reader = new ErpnextReader(repo, scope, isActive);
  }

  readSetup(): Promise<ErpnextResult<ErpnextSetup>> {
    return this.reader.readSetup();
  }

  listPostings(query: PostingPageQuery): Promise<ErpnextResult<PostingPage>> {
    return this.reader.listPostings(query);
  }

  countPostings(options?: PostingCountOptions): Promise<ErpnextResult<PostingCounts>> {
    return this.reader.countPostings(options);
  }

  getPosting(postingId: string): Promise<ErpnextResult<PostingRecord | null>> {
    return this.reader.getPosting(postingId);
  }

  async saveSelection(input: SaveSelectionInput): Promise<ErpnextResult<SelectionSummary>> {
    if (!this.isActive()) return inactive();
    const gated = await this.requirePlugin();
    if (gated) return gated;
    const saved = await this.repo.saveSelection(this.scope.organizationId, {
      customersMode: input.customers_mode,
      invoicesMode: input.invoices_mode,
      cutoverDate: input.cutover_date ?? null,
    });
    if (saved.error) return erpnextRefusal(saved.error);
    return {
      ok: true,
      data: {
        customersMode: saved.data.customers_mode as SelectionSummary["customersMode"],
        invoicesMode: saved.data.invoices_mode as SelectionSummary["invoicesMode"],
        cutoverDate: saved.data.cutover_date,
      },
    };
  }

  async retryPosting(postingId: string): Promise<ErpnextResult<RetryAnswer>> {
    if (!this.isActive()) return inactive();
    const gated = await this.requirePlugin();
    if (gated) return gated;
    const retried = await this.repo.retryPosting(this.scope.organizationId, postingId);
    if (retried.error) return erpnextRefusal(retried.error);
    return { ok: true, data: retried.data };
  }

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

  /**
   * The connection, read as the person under the staff read policy, and a
   * client signed in with its secret, decrypted on the service role for
   * exactly what was read. Nothing is called yet.
   */
  private async openBooks(): Promise<{ ok: true; data: OpenBooks } | ErpnextFailure> {
    const read = await this.repo.readConnection(this.scope.organizationId);
    if (read.error) return erpnextRefusal(read.error);
    if (!read.data) return notConnected();
    const connection = read.data;

    const secret = await this.service.readSecret(this.scope.organizationId, connection);
    if (secret.error) return erpnextRefusal(secret.error);
    if (secret.data === null) return changed();

    const client = this.makeClient(
      { baseUrl: connection.base_url, apiKey: connection.api_key, apiSecret: secret.data },
      TEST_CALL_TIMEOUT_MS
    );
    return { ok: true, data: { connection, client } };
  }

  async saveMapping(input: SaveMappingInput): Promise<ErpnextResult<MappingSummary>> {
    if (!this.isActive()) return inactive();
    const gated = await this.requirePlugin();
    if (gated) return gated;
    const saved = await this.repo.saveMapping(this.scope.organizationId, {
      receivableAccount: input.receivable_account,
      incomeAccount: input.income_account,
      taxAccount: orNull(input.tax_account),
      energyItem: input.energy_item,
      serviceChargeItem: orNull(input.service_charge_item),
      lineShape: input.line_shape,
      customerGroup: orNull(input.customer_group),
      territory: orNull(input.territory),
      customerContact: input.customer_contact ?? false,
      costCenters: input.cost_centers.map((c) => ({ microgridId: c.microgrid_id, costCenter: c.cost_center })),
      tierItems: input.tier_items.map((t) => ({ tier: t.tier, item: t.item })),
    });
    if (saved.error) return erpnextRefusal(saved.error);
    return {
      ok: true,
      data: { version: saved.data.version, costCenters: input.cost_centers.length, tierItems: input.tier_items.length },
    };
  }

  async listBookOptions(): Promise<ErpnextResult<BookOptionsResult>> {
    if (!this.isActive()) return inactive();
    // A read: composeErpnext refused while the plugin was off, and the
    // secret's function refuses while it is off now.
    const opened = await this.openBooks();
    if (!opened.ok) return opened;
    const { connection, client } = opened.data;
    const result = await listBookOptions(client, {
      company: connection.company,
      signal: AbortSignal.timeout(OPTIONS_DEADLINE_MS),
    });
    return { ok: true, data: result };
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
    // 1. The mapping, read as the person, under the staff read policies.
    const mapping = await this.repo.readMapping(this.scope.organizationId);
    if (mapping.error) return erpnextRefusal(mapping.error);

    // 2. The connection, read as the person, and its secret, on the service
    //    role, for exactly what was read.
    const opened = await this.openBooks();
    if (!opened.ok) return opened;
    const { connection, client } = opened.data;

    // 3. The connection, read only, within the test's deadline.
    const signal = AbortSignal.timeout(TEST_DEADLINE_MS);
    const result = await runConnectionTest(client, {
      company: connection.company,
      invoiceSeries: MGM_INVOICE_SERIES,
      signal,
    });
    const connectionPassed = !result.error && result.findings.length === 0;

    // 4. The connection's result, for the version read, unless it says
    //    nothing certain (verificationOf says why a passing failure records
    //    nothing). Recorded before the mapping is checked, so nothing the
    //    mapping's check does can leave it unrecorded.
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

    // 5. Only once the connection passes, the mapping, within the same
    //    deadline. Its result is not recorded, whatever it found: the
    //    erpnext-sync job checks it again before it claims anything for the
    //    organization (./sync-org.ts). If that job stops, revisit this.
    let mappingAnswer: MappingTestAnswer = { state: "not_reached", findings: [], error: null };
    if (connectionPassed && mapping.data === null) {
      mappingAnswer = { state: "not_saved", findings: [], error: null };
    } else if (connectionPassed && mapping.data !== null) {
      try {
        const checked = await checkMapping(client, { company: connection.company, mapping: mapping.data, signal });
        mappingAnswer = { state: "checked", findings: checked.findings, error: checked.error?.code ?? null };
      } catch (error) {
        // As testConnection logs: the error's name only.
        console.error("MGM erpnext mapping check failed", {
          name: error instanceof Error ? error.name : typeof error,
        });
        mappingAnswer = { state: "unavailable", findings: [], error: null };
      }
    }

    return {
      ok: true,
      data: {
        passed:
          connectionPassed &&
          (mappingAnswer.state === "not_saved" ||
            (mappingAnswer.state === "checked" && mappingAnswer.findings.length === 0 && mappingAnswer.error === null)),
        findings: result.findings,
        error: result.error?.code ?? null,
        recorded: ok,
        mapping: mappingAnswer,
      },
    };
  }
}
