/**
 * The erpnext-sync job's Supabase repository keeps nothing a database
 * error said but a DETAIL that has a code's shape
 * (../infrastructure/sync-repository.ts): the codes the job's functions
 * raise pass through, and Postgres's own DETAIL, which can quote values,
 * does not. The functions themselves are tested against the database in
 * src/lib/supabase/__tests__/erpnext_sync.test.ts.
 */
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createErpnextSyncRepository } from "../infrastructure/sync-repository";
import { ErpnextSyncError } from "../sync-repository";

function refusing(details: string | null | undefined) {
  const client = {
    rpc: async () => ({ data: null, error: { message: "a database message that can quote values", details } }),
  } as unknown as SupabaseClient;
  return createErpnextSyncRepository(client, { workerId: "w", runId: "r" });
}

async function codeOf(details: string | null | undefined): Promise<string | null> {
  try {
    await refusing(details).begin("0a000000-0000-4000-8000-000000000001");
  } catch (error) {
    expect(error).toBeInstanceOf(ErpnextSyncError);
    expect((error as Error).message).toBe("erpnext-sync begin failed");
    return (error as ErpnextSyncError).code;
  }
  throw new Error("not refused");
}

describe("a refused database call", () => {
  it("keeps a DETAIL the job's functions raise", async () => {
    expect(await codeOf("erpnext_posting_not_claimed")).toBe("erpnext_posting_not_claimed");
    expect(await codeOf("worker_lease_not_live")).toBe("worker_lease_not_live");
  });

  it("keeps no DETAIL that is not a code", async () => {
    for (const details of [
      'Key (org_id)=(0a000000-0000-4000-8000-000000000001) is not present in table "erpnext_connections".',
      "Failing row contains (0a000000-0000-4000-8000-000000000001, Customer, Somebody's Name).",
      "Results contain 2 rows",
      "ERPNEXT_POSTING_NOT_CLAIMED",
      "",
      "a".repeat(65),
      null,
      undefined,
    ]) {
      expect(await codeOf(details), String(details)).toBeNull();
    }
  });
});
