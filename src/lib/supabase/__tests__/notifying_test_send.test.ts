/**
 * notifying_test_send.test.ts (migration 20261209120000)
 *
 * Notifying's test send (#470, NTF 3; RFC #454 § 4.8), against a live local
 * Supabase:
 *   - notifying_test_sends: its columns, row security on with no policy, no
 *     privilege for any API role (the service role and mgm_agent included),
 *     not in supabase_realtime;
 *   - fn_notifying_test_send: SECURITY DEFINER, owned by postgres,
 *     executable by authenticated alone; refused to anon, the service role
 *     and an agent token; its refusals in order (not staff, then Notifying
 *     off, then an account with no address) counting nothing; for staff,
 *     the caller's own address by email
 *     and today's count; the sixth call of a day refused
 *     (notifying_test_limit) and writing nothing; earlier days' rows taken
 *     away, skipping (not waiting for) a row another transaction holds; and
 *     its limit the one test-notice.ts states for copy.
 *
 * The subscribe function's re-issue (header item 3) is shown by the
 * twice-sent case of notifying.subscribe (src/lib/gui/__tests__/repeat/
 * notifying.ts) and by notifying_records.test.ts's re-subscribe case.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NOTIFYING_TEST_SENDS_PER_DAY } from "@/lib/notifying/test-notice";
import {
  assertEnvironmentReady,
  cleanupTestData,
  clientAs,
  createTestUser,
  LOCAL_SUPABASE_URL,
  mintAgentJwt,
  runAsDatabaseOwner,
  runAsDatabaseOwnerInBackground,
  serviceClient,
  shouldSkip,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

const F = {
  orgA: "a4700000-0000-4000-8000-00000000000a",
  orgB: "a4700000-0000-4000-8000-00000000000b",
  communityA: "a4700000-0000-4000-8001-00000000000a",
  mgA: "a4700000-0000-4000-8002-00000000000a",
  tenantA: "a4700000-0000-4000-8005-00000000000a",
};

const STAMP = Date.now();
const EMAIL = {
  managerA: `notifying-test-mgr-a-${STAMP}@test.local`,
  managerB: `notifying-test-mgr-b-${STAMP}@test.local`,
  superAdmin: `notifying-test-sa-${STAMP}@test.local`,
  tenant: `notifying-test-tenant-${STAMP}@test.local`,
};

let managerA: TestUser;
let managerB: TestUser;
let superAdmin: TestUser;
let tenantUser: TestUser;

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[notifying_test_send] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

const sends = (userId: string) =>
  ownerRows<{ day: string; sends: number }>(
    `SELECT day::text AS day, sends FROM public.notifying_test_sends WHERE user_id = '${userId}' ORDER BY day`,
  );

const testSend = (client: SupabaseClient, org: string) => client.rpc("fn_notifying_test_send", { _org_id: org });

function expectApiRoleRefused(error: { code?: string; message?: string } | null, what: string): void {
  expect(error, what).not.toBeNull();
  expect(
    error?.code === "42501" || error?.message?.toLowerCase().includes("permission denied") || error?.code === "PGRST202",
    `${what}: ${error?.code} ${error?.message}`,
  ).toBe(true);
}

async function insertOrThrow(client: SupabaseClient, table: string, rows: Record<string, unknown>) {
  const { error } = await client.from(table).insert(rows);
  if (error) throw new Error(`[notifying_test_send] fixture insert failed on ${table}: ${error.message}`);
}

desc("20261209120000_notifying_test_send.sql", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    await cleanupTestData({ orgIds: [F.orgA, F.orgB], userEmails: Object.values(EMAIL) });
    const svc = await serviceClient();
    await insertOrThrow(svc, "organizations", { id: F.orgA, name: "Notifying Test Org A" });
    await insertOrThrow(svc, "organizations", { id: F.orgB, name: "Notifying Test Org B" });
    await insertOrThrow(svc, "communities", { id: F.communityA, org_id: F.orgA, name: "Notifying Test Comm A" });
    await insertOrThrow(svc, "microgrids", {
      id: F.mgA,
      community_id: F.communityA,
      name: "Notifying Test MG A",
      currency: "UGX",
      timezone: "Africa/Kampala",
    });
    await insertOrThrow(svc, "tenants", { id: F.tenantA, microgrid_id: F.mgA, display_name: "Notifying Test Tenant", primary_phone: "+256700000470" });
    // Notifying on for A; B has no row, so it is off (the plugin's default).
    await insertOrThrow(svc, "mgm_plugins", { org_id: F.orgA, plugin_name: "notifying", version: "0.1.0", enabled: true });
    managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: F.orgA });
    managerB = await createTestUser({ email: EMAIL.managerB, role: "org_manager", scopeId: F.orgB });
    superAdmin = await createTestUser({ email: EMAIL.superAdmin, role: "super_admin" });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: F.tenantA });
  }, 180_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupTestData({ orgIds: [F.orgA, F.orgB], userEmails: Object.values(EMAIL) });
  }, 60_000);

  // ── Definitions and privileges ─────────────────────────────────────────

  it("pins the table's columns; row security on with no policy; not in supabase_realtime", () => {
    expect(
      ownerRows<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'notifying_test_sends' ORDER BY ordinal_position`,
      ).map((r) => r.column_name),
    ).toEqual(["user_id", "day", "sends"]);
    expect(
      ownerRows(
        `SELECT relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class
          WHERE relnamespace = 'public'::regnamespace AND relname = 'notifying_test_sends'`,
      ),
    ).toEqual([{ rls: true, forced: false }]);
    expect(ownerRows(`SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'notifying_test_sends'`)).toEqual([]);
    expect(
      ownerRows(`SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'notifying_test_sends'`),
    ).toEqual([]);
  });

  it("no API role holds a privilege on the table, by table or by column", () => {
    const rows = ownerRows<{ role: string; privilege: string; held: boolean; any_column: boolean }>(
      `SELECT r AS role, p AS privilege, has_table_privilege(r, 'public.notifying_test_sends', p) AS held,
              has_any_column_privilege(r, 'public.notifying_test_sends', 'SELECT, INSERT, UPDATE, REFERENCES') AS any_column
         FROM unnest(ARRAY['authenticated', 'service_role', 'anon', 'mgm_agent']) AS r,
              unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) AS p`,
    );
    expect(rows).toHaveLength(32);
    for (const row of rows) {
      expect(row.held, `${row.role} ${row.privilege}`).toBe(false);
      expect(row.any_column, `${row.role} columns`).toBe(false);
    }
  });

  it("the function is SECURITY DEFINER, owned by postgres, and executable by authenticated alone", () => {
    expect(
      ownerRows(
        `SELECT p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner, p.proconfig::text AS config,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
                has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
                has_function_privilege('mgm_agent', p.oid, 'EXECUTE') AS mgm_agent
           FROM pg_proc p WHERE p.oid = 'public.fn_notifying_test_send(uuid)'::regprocedure`,
      ),
    ).toEqual([
      {
        definer: true,
        owner: "postgres",
        config: '{"search_path=public, pg_temp"}',
        authenticated: true,
        anon: false,
        service_role: false,
        mgm_agent: false,
      },
    ]);
  });

  it("its limit is the one test-notice.ts states for the page's copy", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261209120000_notifying_test_send.sql"), "utf8");
    const match = /c_per_day CONSTANT INTEGER := (\d+);/.exec(sql);
    expect(match?.[1]).toBe(String(NOTIFYING_TEST_SENDS_PER_DAY));
  });

  // ── Through the database API ───────────────────────────────────────────

  it("refuses anon, the service role and an agent token", async () => {
    const anon = createClient(LOCAL_SUPABASE_URL, testAnonKey()!, { auth: { persistSession: false, autoRefreshToken: false } });
    expectApiRoleRefused((await testSend(anon, F.orgA)).error, "anon");
    expectApiRoleRefused((await testSend(await serviceClient(), F.orgA)).error, "service_role");
    expectApiRoleRefused((await testSend(clientAs(await mintAgentJwt(managerA.userId)), F.orgA)).error, "agent");
  });

  it("refuses in order, counting nothing: not staff of the organization, then Notifying off", async () => {
    // A tenant-only person, and another organization's manager, are not staff of A.
    for (const [who, user] of [
      ["tenant", tenantUser],
      ["manager of B", managerB],
    ] as const) {
      const { error } = await testSend(user.client, F.orgA);
      expect(error?.details, who).toBe("notifying_forbidden");
      expect(sends(user.userId), who).toEqual([]);
    }
    // Staff of B, where Notifying is off.
    const off = await testSend(managerB.client, F.orgB);
    expect(off.error?.details).toBe("notifying_disabled");
    expect(sends(managerB.userId)).toEqual([]);
  });

  it("refuses an account with no address (notifying_test_no_address) before counting a send", async () => {
    // The owner clears the address and puts it back; the caller's token still
    // carries their id, so the call reaches the function's address check.
    const cleared = runAsDatabaseOwner(`UPDATE auth.users SET email = NULL WHERE id = '${managerA.userId}'`);
    if (!cleared.ok) throw new Error(`[notifying_test_send] clearing the address failed: ${cleared.output}`);
    try {
      const { error } = await testSend(managerA.client, F.orgA);
      expect(error).toMatchObject({ code: "55000", details: "notifying_test_no_address" });
      expect(sends(managerA.userId)).toEqual([]);
    } finally {
      const restored = runAsDatabaseOwner(`UPDATE auth.users SET email = '${EMAIL.managerA}' WHERE id = '${managerA.userId}'`);
      if (!restored.ok) throw new Error(`[notifying_test_send] restoring the address failed: ${restored.output}`);
    }
  });

  it("answers staff their own address by email and today's count, and refuses the sixth send of a day, writing nothing", async () => {
    for (let n = 1; n <= NOTIFYING_TEST_SENDS_PER_DAY; n++) {
      const { data, error } = await testSend(managerA.client, F.orgA);
      expect(error, `send ${n}`).toBeNull();
      expect(data, `send ${n}`).toEqual([
        { channel: "email", address: EMAIL.managerA, sends_today: n, sends_per_day: NOTIFYING_TEST_SENDS_PER_DAY },
      ]);
    }
    const spent = await testSend(managerA.client, F.orgA);
    expect(spent.error).toMatchObject({ code: "54000", details: "notifying_test_limit" });
    expect(sends(managerA.userId).map((r) => r.sends)).toEqual([NOTIFYING_TEST_SENDS_PER_DAY]);
    // A super admin is staff of every organization, and has a count of their own.
    const sa = await testSend(superAdmin.client, F.orgA);
    expect(sa.error).toBeNull();
    expect(sa.data).toEqual([{ channel: "email", address: EMAIL.superAdmin, sends_today: 1, sends_per_day: NOTIFYING_TEST_SENDS_PER_DAY }]);
  });

  it("takes away earlier days' rows", async () => {
    runAsDatabaseOwner(
      `INSERT INTO public.notifying_test_sends (user_id, day, sends)
       VALUES ('${superAdmin.userId}', (now() AT TIME ZONE 'UTC')::date - 3, 5)`,
    );
    expect(sends(superAdmin.userId)).toHaveLength(2);
    const { error } = await testSend(superAdmin.client, F.orgA);
    expect(error).toBeNull();
    // The earlier day is gone; today's count went on from the send above.
    expect(sends(superAdmin.userId).map((r) => r.sends)).toEqual([2]);
  });

  it("skips an earlier day's row another transaction holds, without waiting for it", async () => {
    // Two rows of an earlier day: a second connection holds the first, as
    // another person's test send in the middle of its pass would. The pass
    // takes its rows FOR UPDATE SKIP LOCKED, so the send deletes the other
    // row and commits while the first is still held. The holder ends once
    // that delete is visible; if the send waited for the held row instead,
    // the delete would never commit while the holder runs, and the holder
    // fails after 30 seconds.
    const day = "2001-01-01";
    const held = tenantUser.userId;
    const free = managerB.userId;
    const seeded = runAsDatabaseOwner(
      `INSERT INTO public.notifying_test_sends (user_id, day, sends) VALUES ('${held}', '${day}', 1), ('${free}', '${day}', 1)`,
    );
    if (!seeded.ok) throw new Error(`[notifying_test_send] seeding earlier rows failed: ${seeded.output}`);
    const key = 974_700;
    const holder = runAsDatabaseOwnerInBackground(
      [
        "DO $hold$",
        "DECLARE",
        "  deadline timestamptz := clock_timestamp() + interval '30 seconds';",
        "BEGIN",
        `  PERFORM 1 FROM public.notifying_test_sends WHERE user_id = '${held}' AND day = '${day}' FOR UPDATE;`,
        `  PERFORM pg_advisory_xact_lock(${key});`,
        "  LOOP",
        `    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.notifying_test_sends WHERE user_id = '${free}' AND day = '${day}');`,
        "    IF clock_timestamp() > deadline THEN",
        "      RAISE EXCEPTION 'holder: the test send did not delete the row nobody held';",
        "    END IF;",
        "    PERFORM pg_sleep(0.05);",
        "  END LOOP;",
        "END",
        "$hold$",
      ].join("\n"),
    );
    const started = Date.now();
    for (;;) {
      const probe = runAsDatabaseOwner(
        `SELECT count(*)::int AS held FROM pg_locks WHERE locktype = 'advisory' AND objid = ${key} AND objsubid = 1 AND granted`,
      );
      if (probe.ok && (JSON.parse(probe.stdout) as { held: number }[])[0]?.held === 1) break;
      if (holder.finished()) throw new Error(`[notifying_test_send] holder ended early:\n${(await holder.done).output}`);
      if (Date.now() - started > 20_000) throw new Error("[notifying_test_send] holder did not take its lock within 20 seconds");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const sent = await testSend(superAdmin.client, F.orgA);
    expect(sent.error).toBeNull();
    const holderResult = await holder.done;
    expect(holderResult.ok, holderResult.output).toBe(true);
    // The held row stays for a later call; the other one went.
    expect(sends(held)).toEqual([{ day, sends: 1 }]);
    expect(sends(free)).toEqual([]);
    runAsDatabaseOwner(`DELETE FROM public.notifying_test_sends WHERE user_id = '${held}'`);
  });
});
