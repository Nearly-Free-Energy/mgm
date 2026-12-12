/**
 * notifying_records.test.ts (migration 20261208150000)
 *
 * Notifying's records (#468, NTF 1; RFC #454 § 4.5 to § 4.7, § 5.3, § 8),
 * against a live local Supabase:
 *   - definitions and privileges: the three tables' columns, row security,
 *     the one own-rows policy on notifying_subscriptions and none on the
 *     other two, SELECT on subscriptions the only privilege of any API role,
 *     nothing for anon, service_role or mgm_agent, no realtime; the
 *     person-facing functions executable by authenticated alone, and
 *     fn_notifying_enqueue, the re-check and the guards by no API role;
 *   - through the database API: direct writes refused to every API role;
 *     fn_notifying_enqueue and the re-check refused to every API role; the
 *     person-facing functions refused to anon, the service role and an
 *     agent token, and their refusals in order (forbidden before disabled,
 *     disabled before an unknown topic); reads that ask no plugin;
 *   - the staff re-check agrees with user_can_access_org for each fixture
 *     user (RFC § 4.5);
 *   - inside a transaction that adds a test topic and test worker jobs:
 *     subscribing, re-subscribing and unsubscribing, who reads which
 *     subscription, the guards and keys, fn_notifying_enqueue's refusals,
 *     its 'skipped' while Notifying is off, its fan-out by minimum severity
 *     and its repeated dedupe key, and the health and source counts.
 *
 * The suite's own test topic and test jobs are not in the topic CHECKs or
 * fn_worker_job_spec (which list monitoring.incident, and notifying-deliver
 * and monitoring-evaluate, from 20261209130000 and 20261209140000), so no row
 * of these tables is committed. Every case that needs one runs in an owner block
 * that re-issues the topic CHECKs with a test topic and fn_worker_job_spec
 * with this run's test jobs, acts as a signed-in person where it needs one
 * (request.jwt.claims and SET LOCAL ROLE authenticated, as PostgREST does),
 * and ends by raising its report, so nothing it did, the CHECKs and the
 * function included, is kept. The end-to-end hand-over, from
 * fn_monitoring_apply under a lease opened by E8's lease function with a
 * real topic, waits for MON 5 (#472): see the todo at the end.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import {
  assertEnvironmentReady,
  shouldSkip,
  serviceClient,
  cleanupTestData,
  createTestUser,
  runAsDatabaseOwner,
  clientAs,
  mintAgentJwt,
  raceAgainstHeldTransaction,
  LOCAL_SUPABASE_URL,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[notifying_records] SKIP_RLS_TESTS=1 — skipping suite.");
}

const F = {
  orgA: "a4680000-0000-4000-8000-00000000000a",
  orgB: "a4680000-0000-4000-8000-00000000000b",
  communityA: "a4680000-0000-4000-8001-00000000000a",
  mgA: "a4680000-0000-4000-8002-00000000000a",
  tenantA: "a4680000-0000-4000-8005-00000000000a",
  source: "a4680000-0000-4000-8009-000000000001",
  source2: "a4680000-0000-4000-8009-000000000002",
};

const STAMP = Date.now();
const EMAIL = {
  managerA: `notifying-mgr-a-${STAMP}@test.local`,
  managerB: `notifying-mgr-b-${STAMP}@test.local`,
  superAdmin: `notifying-sa-${STAMP}@test.local`,
  tenant: `notifying-tenant-${STAMP}@test.local`,
  noRole: `notifying-norole-${STAMP}@test.local`,
};

/** The test producer and its topic: a plugin name no catalog entry has, so nothing else can match it. */
const PRODUCER = "zzproducer";
const TOPIC = `${PRODUCER}.test`;
/**
 * Test jobs: an installation job of the producer, one of another plugin, an
 * organization job of the producer, and a second installation job of the
 * producer for a worker whose run has settled (each job has one worker row
 * per scope, mgm_workers_job_org_key).
 */
const JOB = {
  duty: `test-notify-duty-${STAMP}`,
  other: `test-notify-other-${STAMP}`,
  orgJob: `test-notify-org-${STAMP}`,
  settled: `test-notify-settled-${STAMP}`,
};

const TEST_SPEC = `
CREATE OR REPLACE FUNCTION public.fn_worker_job_spec(
  _job TEXT, OUT plugin TEXT, OUT scope TEXT, OUT kind TEXT, OUT failure_limit INTEGER, OUT while_off TEXT)
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $spec$
BEGIN
  IF _job = '${JOB.duty}' THEN
    plugin := '${PRODUCER}'; scope := 'installation'; kind := 'application'; failure_limit := 3; while_off := 'skip';
  ELSIF _job = '${JOB.other}' THEN
    plugin := 'operations'; scope := 'installation'; kind := 'application'; failure_limit := 3; while_off := 'skip';
  ELSIF _job = '${JOB.orgJob}' THEN
    plugin := '${PRODUCER}'; scope := 'org'; kind := 'application'; failure_limit := 3; while_off := 'skip';
  ELSIF _job = '${JOB.settled}' THEN
    plugin := '${PRODUCER}'; scope := 'installation'; kind := 'application'; failure_limit := 3; while_off := 'skip';
  END IF;
END;
$spec$`;

/** The topic CHECKs with the test topic (header item 2 of the migration lists none). */
const WITH_TEST_TOPIC = ["notifying_subscriptions", "notifying_notices"]
  .map(
    (table) =>
      `  ALTER TABLE public.${table} DROP CONSTRAINT ${table}_topic_known;\n` +
      `  ALTER TABLE public.${table} ADD CONSTRAINT ${table}_topic_known CHECK (topic = ANY (ARRAY['${TOPIC}']::TEXT[]));`,
  )
  .join("\n");

let managerA: TestUser;
let managerB: TestUser;
let superAdmin: TestUser;
let tenantUser: TestUser;
let noRole: TestUser;

// ── Helpers ─────────────────────────────────────────────────────────────

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[notifying_records] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

/**
 * Runs PL/pgSQL as the owner with the test topic and test jobs known, in a
 * block that always ends by raising its report (so nothing it did is kept),
 * and returns the report. `body` adds to `v_res` through `step` and `val`.
 */
function ownerReport<T>(body: string, declare = ""): T {
  const result = runAsDatabaseOwner(
    [
      "DO $report$",
      `DECLARE v_res jsonb := '{}'; v_state text; v_detail text; v_con text; v_msg text; ${declare}`,
      "BEGIN",
      `  EXECUTE $ddl$${TEST_SPEC}$ddl$;`,
      WITH_TEST_TOPIC,
      body,
      "  RESET ROLE;",
      "  RAISE EXCEPTION 'REPORT|%', v_res;",
      "END",
      "$report$",
    ].join("\n"),
  );
  const match = /REPORT\|(.*)/.exec(result.output);
  if (!match) throw new Error(`[notifying_records] owner report failed: ${result.output}`);
  return JSON.parse(match[1]) as T;
}

interface StepResult {
  ok: boolean;
  sqlstate?: string;
  detail?: string | null;
  constraint?: string | null;
  message?: string;
}

/** PL/pgSQL that runs `sql` in a sub-transaction and records how it ended in `v_res` under `name`. */
function step(name: string, sql: string): string {
  return [
    "  BEGIN",
    `    ${sql};`,
    `    v_res := v_res || jsonb_build_object('${name}', jsonb_build_object('ok', true));`,
    "  EXCEPTION WHEN OTHERS THEN",
    "    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_detail = PG_EXCEPTION_DETAIL, v_con = CONSTRAINT_NAME, v_msg = MESSAGE_TEXT;",
    `    v_res := v_res || jsonb_build_object('${name}', jsonb_build_object('ok', false, 'sqlstate', v_state, 'detail', v_detail, 'constraint', v_con, 'message', v_msg));`,
    "  END;",
  ].join("\n");
}

/** PL/pgSQL that records the value of `expr` in `v_res` under `name`. */
function val(name: string, expr: string): string {
  return `  v_res := v_res || jsonb_build_object('${name}', to_jsonb((${expr})));`;
}

/** PL/pgSQL that acts as `userId` signed in, as PostgREST does; `asOwner` goes back. */
function asUser(userId: string | null): string {
  const claims = userId ? JSON.stringify({ sub: userId, role: "authenticated" }) : JSON.stringify({ role: "authenticated" });
  return `  RESET ROLE;\n  PERFORM set_config('request.jwt.claims', '${claims}', true);\n  SET LOCAL ROLE authenticated;`;
}
const asOwner = "  RESET ROLE;";

/** A worker row and, unless `lease` is null, an open run with that lease (an interval from now). */
function worker(id: string, job: string, scope: "installation" | "org", org: string | null, lease: string | null): string {
  const run = lease
    ? `\n  INSERT INTO public.mgm_worker_runs (worker_id, started_at, lease_expires_at) VALUES ('${id}', now() - interval '2 hours', now() + interval '${lease}');`
    : "";
  return `  INSERT INTO public.mgm_workers (id, job, scope_type, org_id, label) VALUES ('${id}', '${job}', '${scope}', ${org ? `'${org}'` : "NULL"}, 'Test');${run}`;
}

/** A call of fn_notifying_enqueue as SQL. */
function enqueue(args: {
  worker: string;
  org?: string;
  topic?: string;
  event?: string;
  severity?: string;
  source?: string;
  dedupe?: string;
  facts?: string;
  labels?: string;
}): string {
  const q = (v: string) => `'${v}'`;
  return `public.fn_notifying_enqueue(${q(args.worker)}, ${q(args.org ?? F.orgA)}, ${q(args.topic ?? TOPIC)}, ${q(args.event ?? "opened")}, ${q(args.severity ?? "warn")}, ${q(args.source ?? F.source)}, ${q(args.dedupe ?? `${F.source}:opened`)}, ${args.facts ?? `'{"level": 1}'::jsonb`}, ${args.labels ?? `'{"name": "Site"}'::jsonb`})`;
}

function expectApiRoleRefused(error: { code?: string; message?: string } | null, what: string): void {
  expect(error, what).not.toBeNull();
  expect(
    error?.code === "42501" || error?.message?.toLowerCase().includes("permission denied") || error?.code === "PGRST202",
    `${what}: ${error?.code} ${error?.message}`,
  ).toBe(true);
}

function anonClient(): SupabaseClient {
  return createClient(LOCAL_SUPABASE_URL, testAnonKey()!, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function insertOrThrow(client: SupabaseClient, table: string, rows: Record<string, unknown> | Record<string, unknown>[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await client.from(table).insert(rows as any);
  if (error) throw new Error(`[notifying_records] fixture insert failed on ${table}: ${error.message}`);
}

async function cleanupFixtures(): Promise<void> {
  await cleanupTestData({ orgIds: [F.orgA, F.orgB], userEmails: Object.values(EMAIL) });
}

const TABLES = ["notifying_subscriptions", "notifying_notices", "notifying_deliveries"] as const;

const COLUMNS: Record<(typeof TABLES)[number], string[]> = {
  notifying_subscriptions: ["id", "user_id", "org_id", "topic", "channel", "minimum_severity", "created_at", "updated_at"],
  notifying_notices: ["id", "org_id", "topic", "event", "severity", "source_id", "dedupe_key", "facts", "labels", "created_at"],
  notifying_deliveries: [
    "id",
    "notice_id",
    "org_id",
    "subscription_id",
    "channel",
    "status",
    "attempt_count",
    "next_retry_at",
    "lease_expires_at",
    "last_error_code",
    "created_at",
    "settled_at",
  ],
};

const GUARDS: Record<(typeof TABLES)[number], string> = {
  notifying_subscriptions: "fn_notifying_subscriptions_guard_update",
  notifying_notices: "fn_notifying_notices_guard_update",
  notifying_deliveries: "fn_notifying_deliveries_guard_update",
};

/** The columns a guard lets change freely, which its body names as such; every other column it compares. */
const MAY_CHANGE: Record<(typeof TABLES)[number], string[]> = {
  notifying_subscriptions: ["minimum_severity", "updated_at"],
  notifying_notices: [],
  notifying_deliveries: [],
};

// fn_notifying_test_send is 20261209120000's (#470), held to the same grant; notifying_test_send.test.ts pins the rest of it.
const PERSON_FUNCTIONS = [
  "fn_notifying_health",
  "fn_notifying_source_counts",
  "fn_notifying_subscribe",
  "fn_notifying_test_send",
  "fn_notifying_unsubscribe",
];
// The notifying-deliver job's worker functions, 20261209130000's (#469):
// service_role alone; notifying_deliver.test.ts pins the rest of them.
const WORKER_FUNCTIONS = ["fn_notifying_claim", "fn_notifying_due", "fn_notifying_prune", "fn_notifying_settle"];
const CLOSED_FUNCTIONS = [
  "fn_notifying_deliveries_guard_update",
  // The job's cron entry's function (20261209130000), run by pg_cron as its owner.
  "fn_notifying_deliver_post",
  // 20261209130000's helpers (header item 12), run as the owner by the worker functions and health.
  "fn_notifying_delivery_claimable",
  "fn_notifying_enqueue",
  "fn_notifying_notices_guard_update",
  "fn_notifying_overdue",
  "fn_notifying_recipient_is_staff",
  "fn_notifying_subscriptions_guard_update",
];

desc("20261208150000_notifying_records.sql", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(svc, "organizations", [
      { id: F.orgA, name: "Notifying Org A" },
      { id: F.orgB, name: "Notifying Org B" },
    ]);
    await insertOrThrow(svc, "communities", { id: F.communityA, org_id: F.orgA, name: "Notifying Comm A" });
    await insertOrThrow(svc, "microgrids", {
      id: F.mgA,
      community_id: F.communityA,
      name: "Notifying MG A",
      currency: "UGX",
      timezone: "Africa/Kampala",
    });
    await insertOrThrow(svc, "tenants", {
      id: F.tenantA,
      microgrid_id: F.mgA,
      display_name: "Notifying Tenant",
      primary_phone: "+256700000468",
    });
    // Notifying on for A; B has no row, so it is off (the plugin's default).
    await insertOrThrow(svc, "mgm_plugins", { org_id: F.orgA, plugin_name: "notifying", version: "0.1.0", enabled: true });

    managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: F.orgA });
    managerB = await createTestUser({ email: EMAIL.managerB, role: "org_manager", scopeId: F.orgB });
    superAdmin = await createTestUser({ email: EMAIL.superAdmin, role: "super_admin" });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: F.tenantA });
    noRole = await createTestUser({ email: EMAIL.noRole, role: null });
  }, 180_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  // ── Definitions and privileges ─────────────────────────────────────────

  it("pins each table's columns", () => {
    for (const table of TABLES) {
      const columns = ownerRows<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = '${table}' ORDER BY ordinal_position`,
      ).map((r) => r.column_name);
      expect(columns, table).toEqual(COLUMNS[table]);
    }
  });

  it("each guard compares every pinned column of its table", () => {
    for (const table of TABLES) {
      const def = ownerRows<{ def: string }>(
        `SELECT pg_get_functiondef('public.${GUARDS[table]}()'::regprocedure) AS def`,
      )[0].def;
      for (const column of COLUMNS[table]) {
        if (MAY_CHANGE[table].includes(column)) {
          // A column the guard lets change is named in its body as one that may.
          expect(def, `${GUARDS[table]} ${column}`).toMatch(new RegExp(`--[^\n]*\\b${column}\\b[^\n]*may change`));
          expect(def, `${GUARDS[table]} ${column}`).not.toContain(`NEW.${column} IS DISTINCT FROM OLD.${column}`);
        } else {
          expect(def, `${GUARDS[table]} ${column}`).toContain(`NEW.${column} IS DISTINCT FROM OLD.${column}`);
        }
      }
    }
    const triggers = ownerRows<{ table: string; name: string; def: string }>(
      `SELECT c.relname AS table, t.tgname AS name, pg_get_triggerdef(t.oid) AS def FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal AND c.relname IN (${TABLES.map((t) => `'${t}'`).join(", ")}) ORDER BY 1`,
    );
    expect(triggers.map((t) => [t.table, t.name])).toEqual([
      ["notifying_deliveries", "trg_notifying_deliveries_guard_update"],
      ["notifying_notices", "trg_notifying_notices_guard_update"],
      ["notifying_subscriptions", "trg_notifying_subscriptions_guard_update"],
    ]);
    for (const t of triggers) expect(t.def, t.name).toMatch(/BEFORE UPDATE ON public\.\w+ FOR EACH ROW/);
  });

  it("row security is on (not forced) on all three; one own-rows FOR SELECT policy on subscriptions and none elsewhere; none in supabase_realtime", () => {
    const tables = ownerRows<{ name: string; rls: boolean; forced: boolean }>(
      `SELECT relname AS name, relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname IN (${TABLES.map((t) => `'${t}'`).join(", ")}) ORDER BY 1`,
    );
    expect(tables).toEqual([...TABLES].sort().map((name) => ({ name, rls: true, forced: false })));
    const policies = ownerRows<{ table: string; name: string; cmd: string; roles: string; permissive: string; qual: string; with_check: string | null }>(
      `SELECT tablename AS table, policyname AS name, cmd, roles::text AS roles, permissive, qual, with_check FROM pg_policies
        WHERE schemaname = 'public' AND tablename IN (${TABLES.map((t) => `'${t}'`).join(", ")}) ORDER BY 1`,
    );
    expect(policies).toEqual([
      {
        table: "notifying_subscriptions",
        name: "People can read their own notice subscriptions",
        cmd: "SELECT",
        roles: "{authenticated}",
        permissive: "PERMISSIVE",
        qual: "(user_id = auth.uid())",
        with_check: null,
      },
    ]);
    expect(
      ownerRows(
        `SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename IN (${TABLES.map((t) => `'${t}'`).join(", ")})`,
      ),
    ).toEqual([]);
  });

  it("authenticated holds SELECT on subscriptions alone; service_role, anon and mgm_agent hold nothing; no column grant reopens a write", () => {
    const privileges = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "MAINTAIN"];
    const roles = ["authenticated", "service_role", "anon", "mgm_agent"];
    const rows = ownerRows<{ table: string; role: string; privilege: string; held: boolean }>(
      `SELECT t AS table, r AS role, p AS privilege, has_table_privilege(r, 'public.' || t, p) AS held
         FROM unnest(ARRAY[${TABLES.map((t) => `'${t}'`).join(", ")}]) AS t,
              unnest(ARRAY[${roles.map((r) => `'${r}'`).join(", ")}]) AS r,
              unnest(ARRAY[${privileges.map((p) => `'${p}'`).join(", ")}]) AS p`,
    );
    expect(rows).toHaveLength(TABLES.length * roles.length * privileges.length);
    for (const row of rows) {
      const expected = row.privilege === "SELECT" && row.role === "authenticated" && row.table === "notifying_subscriptions";
      expect(row.held, `${row.role} ${row.privilege} ${row.table}`).toBe(expected);
    }
    const columns = ownerRows<{ writes: boolean; others_read: boolean }>(
      `SELECT bool_or(has_any_column_privilege(r, 'public.' || t, 'INSERT, UPDATE, REFERENCES')) AS writes,
              bool_or((r <> 'authenticated' OR t <> 'notifying_subscriptions') AND has_any_column_privilege(r, 'public.' || t, 'SELECT')) AS others_read
         FROM unnest(ARRAY[${TABLES.map((t) => `'${t}'`).join(", ")}]) AS t,
              unnest(ARRAY[${roles.map((r) => `'${r}'`).join(", ")}]) AS r`,
    );
    expect(columns).toEqual([{ writes: false, others_read: false }]);
  });

  it("the person-facing functions are SECURITY DEFINER and executable by authenticated alone; the enqueue, the re-check and the guards by no API role", () => {
    const rows = ownerRows<{
      fn: string;
      definer: boolean;
      owner: string;
      config: string;
      authenticated: boolean;
      anon: boolean;
      service_role: boolean;
      mgm_agent: boolean;
      public: boolean;
    }>(
      `SELECT p.proname AS fn, p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner, p.proconfig::text AS config,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
              has_function_privilege('mgm_agent', p.oid, 'EXECUTE') AS mgm_agent,
              COALESCE(p.proacl::text, '') LIKE '%=X/%' AND COALESCE(p.proacl::text, '') ~ '(^|[{,])=X/' AS public
         FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'fn_notifying%'
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.fn)).toEqual([...PERSON_FUNCTIONS, ...WORKER_FUNCTIONS, ...CLOSED_FUNCTIONS].sort());
    for (const row of rows) {
      const person = PERSON_FUNCTIONS.includes(row.fn);
      const worker = WORKER_FUNCTIONS.includes(row.fn);
      const definer = person || worker || row.fn === "fn_notifying_enqueue" || row.fn === "fn_notifying_deliver_post";
      expect(row, row.fn).toEqual({
        fn: row.fn,
        definer,
        owner: "postgres",
        config: '{"search_path=public, pg_temp"}',
        authenticated: person,
        anon: false,
        service_role: worker,
        mgm_agent: false,
        public: false,
      });
    }
  });

  it("the topic CHECKs list the topics the root registers (monitoring.incident, 20261209140000) and the channel CHECKs list email", () => {
    const defs = ownerRows<{ name: string; def: string }>(
      `SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname IN ('notifying_subscriptions_topic_known', 'notifying_notices_topic_known',
                          'notifying_subscriptions_channel_known', 'notifying_deliveries_channel_known')
        ORDER BY 1`,
    );
    expect(defs).toEqual([
      { name: "notifying_deliveries_channel_known", def: "CHECK ((channel = ANY (ARRAY['email'::text])))" },
      { name: "notifying_notices_topic_known", def: "CHECK ((topic = ANY (ARRAY['monitoring.incident'::text])))" },
      { name: "notifying_subscriptions_channel_known", def: "CHECK ((channel = ANY (ARRAY['email'::text])))" },
      { name: "notifying_subscriptions_topic_known", def: "CHECK ((topic = ANY (ARRAY['monitoring.incident'::text])))" },
    ]);
  });

  // ── Through the database API ───────────────────────────────────────────

  it("no API role can insert, update or delete a row of any of the three tables", async () => {
    const svc = await serviceClient();
    const writers: [string, SupabaseClient][] = [
      ["anon", anonClient()],
      ["org manager", managerA.client],
      ["super admin", superAdmin.client],
      ["service_role", svc],
    ];
    const rowOf: Record<(typeof TABLES)[number], Record<string, unknown>> = {
      notifying_subscriptions: { user_id: managerA.userId, org_id: F.orgA, topic: TOPIC, channel: "email", minimum_severity: "warn" },
      notifying_notices: { org_id: F.orgA, topic: TOPIC, event: "opened", severity: "warn", source_id: F.source, dedupe_key: "k", facts: {}, labels: {} },
      notifying_deliveries: { notice_id: F.source, org_id: F.orgA, channel: "email" },
    };
    for (const [who, client] of writers) {
      for (const table of TABLES) {
        const ins = await client.from(table).insert(rowOf[table]);
        expectApiRoleRefused(ins.error, `${who} insert ${table}`);
        const upd = await client.from(table).update({ org_id: F.orgB }).eq("org_id", F.orgA);
        expectApiRoleRefused(upd.error, `${who} update ${table}`);
        const del = await client.from(table).delete().eq("org_id", F.orgA);
        expectApiRoleRefused(del.error, `${who} delete ${table}`);
      }
    }
  });

  it("no API role, an agent token included, can call fn_notifying_enqueue or fn_notifying_recipient_is_staff", async () => {
    const callers: [string, SupabaseClient][] = [
      ["anon", anonClient()],
      ["org manager", managerA.client],
      ["super admin", superAdmin.client],
      ["service_role", await serviceClient()],
      ["agent", clientAs(await mintAgentJwt(superAdmin.userId))],
    ];
    for (const [who, client] of callers) {
      const enq = await client.rpc("fn_notifying_enqueue", {
        _worker: F.source,
        _org: F.orgA,
        _topic: TOPIC,
        _event: "opened",
        _severity: "warn",
        _source_id: F.source,
        _dedupe_key: "k",
        _facts: {},
        _labels: {},
      });
      expectApiRoleRefused(enq.error, `${who} fn_notifying_enqueue`);
      const staff = await client.rpc("fn_notifying_recipient_is_staff", { _user_id: managerA.userId, _org_id: F.orgA });
      expectApiRoleRefused(staff.error, `${who} fn_notifying_recipient_is_staff`);
    }
  });

  it("anon, the service role and an agent token are refused every person-facing function", async () => {
    const callers: [string, SupabaseClient][] = [
      ["anon", anonClient()],
      ["service_role", await serviceClient()],
      ["agent", clientAs(await mintAgentJwt(managerA.userId))],
    ];
    for (const [who, client] of callers) {
      for (const [fn, args] of [
        ["fn_notifying_subscribe", { _org_id: F.orgA, _topic: TOPIC, _channel: "email", _minimum_severity: "warn" }],
        ["fn_notifying_unsubscribe", { _org_id: F.orgA, _topic: TOPIC, _channel: "email" }],
        ["fn_notifying_health", { _org_id: F.orgA }],
        ["fn_notifying_source_counts", { _org_id: F.orgA, _topic: TOPIC, _source_id: F.source }],
      ] as const) {
        const { error } = await client.rpc(fn, args);
        expectApiRoleRefused(error, `${who} ${fn}`);
      }
    }
  });

  it("subscribe and unsubscribe refuse in order: arguments, then not staff, then Notifying off, then an unknown topic", async () => {
    const subscribe = (client: SupabaseClient, org: string, topic = TOPIC, severity = "warn", channel = "email") =>
      client.rpc("fn_notifying_subscribe", { _org_id: org, _topic: topic, _channel: channel, _minimum_severity: severity });
    const detail = async (answer: PromiseLike<{ error: { details?: string | null } | null }>) => (await answer).error?.details;

    expect(await detail(subscribe(managerA.client, F.orgA, TOPIC, "loud"))).toBe("notifying_arguments");
    // Not staff of A, before the plugin is asked: B's manager, a tenant, a person with no role.
    for (const user of [managerB, tenantUser, noRole]) {
      expect(await detail(subscribe(user.client, F.orgA))).toBe("notifying_forbidden");
      expect(
        await detail(user.client.rpc("fn_notifying_unsubscribe", { _org_id: F.orgA, _topic: TOPIC, _channel: "email" })),
      ).toBe("notifying_forbidden");
    }
    // Staff of B, where Notifying is off.
    expect(await detail(subscribe(managerB.client, F.orgB))).toBe("notifying_disabled");
    expect(
      await detail(managerB.client.rpc("fn_notifying_unsubscribe", { _org_id: F.orgB, _topic: TOPIC, _channel: "email" })),
    ).toBe("notifying_disabled");
    // Staff of A, where Notifying is on: no topic is registered yet.
    expect(await detail(subscribe(managerA.client, F.orgA))).toBe("notifying_topic_unknown");
    expect(await detail(subscribe(superAdmin.client, F.orgB, TOPIC))).toBe("notifying_disabled");
    // Unsubscribing from nothing answers false.
    const removed = await managerA.client.rpc("fn_notifying_unsubscribe", { _org_id: F.orgA, _topic: TOPIC, _channel: "email" });
    expect(removed).toMatchObject({ error: null, data: false });
    expect(ownerRows(`SELECT 1 FROM public.notifying_subscriptions WHERE org_id IN ('${F.orgA}', '${F.orgB}')`)).toEqual([]);
  });

  it("health and source counts answer staff, with no plugin asked, and refuse anyone else", async () => {
    for (const [client, org] of [
      [managerA.client, F.orgA],
      [superAdmin.client, F.orgB],
      // B has Notifying off: reads ask no plugin.
      [managerB.client, F.orgB],
    ] as const) {
      expect(await client.rpc("fn_notifying_health", { _org_id: org })).toMatchObject({ error: null, data: [] });
      expect(
        await client.rpc("fn_notifying_source_counts", { _org_id: org, _topic: TOPIC, _source_id: F.source }),
      ).toMatchObject({ error: null, data: [] });
    }
    for (const user of [managerB, tenantUser, noRole]) {
      const health = await user.client.rpc("fn_notifying_health", { _org_id: F.orgA });
      expect(health.error?.details).toBe("notifying_forbidden");
      const counts = await user.client.rpc("fn_notifying_source_counts", { _org_id: F.orgA, _topic: TOPIC, _source_id: F.source });
      expect(counts.error?.details).toBe("notifying_forbidden");
    }
  });

  it("the claim's staff re-check agrees with user_can_access_org for each fixture user (RFC #454 § 4.5)", async () => {
    const users: [string, TestUser][] = [
      ["super admin", superAdmin],
      ["manager of A", managerA],
      ["manager of B", managerB],
      ["tenant-only", tenantUser],
      ["no role", noRole],
    ];
    const recheck = ownerRows<{ user_id: string; org: string; staff: boolean }>(
      `SELECT u AS user_id, o AS org, public.fn_notifying_recipient_is_staff(u, o) AS staff
         FROM unnest(ARRAY[${users.map(([, u]) => `'${u.userId}'::uuid`).join(", ")}]) AS u,
              unnest(ARRAY['${F.orgA}'::uuid, '${F.orgB}'::uuid]) AS o`,
    );
    const expected: Record<string, Record<string, boolean>> = {};
    for (const [who, user] of users) {
      for (const org of [F.orgA, F.orgB]) {
        const { data, error } = await user.client.rpc("user_can_access_org", { _org_id: org });
        expect(error, `${who} user_can_access_org`).toBeNull();
        const row = recheck.find((r) => r.user_id === user.userId && r.org === org);
        expect(row?.staff, `${who} on ${org === F.orgA ? "A" : "B"}`).toBe(data);
        (expected[who] ??= {})[org === F.orgA ? "A" : "B"] = data as boolean;
      }
    }
    // And the answers are the ones the fixture means, so agreement is not two falses.
    expect(expected).toEqual({
      "super admin": { A: true, B: true },
      "manager of A": { A: true, B: false },
      "manager of B": { A: false, B: true },
      "tenant-only": { A: false, B: false },
      "no role": { A: false, B: false },
    });
  });

  // ── With a test topic, inside a transaction that is never kept ─────────

  it("a person subscribes themself, re-subscribing keeps the one row, and unsubscribing removes it once", () => {
    const sub = (severity: string, channel = "email") =>
      `PERFORM public.fn_notifying_subscribe('${F.orgA}', '${TOPIC}', '${channel}', '${severity}')`;
    const r = ownerReport<Record<string, unknown>>(
      [
        asUser(null),
        step("unauthenticated", sub("warn")),
        asUser(managerA.userId),
        step("channel_unknown", sub("warn", "sms")),
        val("first", `SELECT to_jsonb(s) - 'created_at' - 'updated_at' - 'id' FROM public.fn_notifying_subscribe('${F.orgA}', '${TOPIC}', 'email', 'warn') s`),
        val("first_id", `SELECT (public.fn_notifying_subscribe('${F.orgA}', '${TOPIC}', 'email', 'warn')).id`),
        val("again_id", `SELECT (public.fn_notifying_subscribe('${F.orgA}', '${TOPIC}', 'email', 'critical')).id`),
        val("own_rows", `SELECT jsonb_agg(jsonb_build_object('topic', topic, 'minimum_severity', minimum_severity)) FROM public.notifying_subscriptions`),
        asUser(superAdmin.userId),
        step("super_admin_subscribes_to_a", sub("info")),
        val("super_admin_reads", `SELECT count(*) FROM public.notifying_subscriptions`),
        asUser(managerB.userId),
        val("manager_b_reads", `SELECT count(*) FROM public.notifying_subscriptions`),
        asUser(tenantUser.userId),
        val("tenant_reads", `SELECT count(*) FROM public.notifying_subscriptions`),
        asUser(noRole.userId),
        val("no_role_reads", `SELECT count(*) FROM public.notifying_subscriptions`),
        asUser(managerA.userId),
        val("removed", `SELECT public.fn_notifying_unsubscribe('${F.orgA}', '${TOPIC}', 'email')`),
        val("removed_again", `SELECT public.fn_notifying_unsubscribe('${F.orgA}', '${TOPIC}', 'email')`),
        asOwner,
        val("left", `SELECT count(*) FROM public.notifying_subscriptions WHERE org_id = '${F.orgA}'`),
      ].join("\n"),
    );
    expect(r.unauthenticated).toMatchObject({ ok: false, sqlstate: "42501", detail: "notifying_unauthenticated" });
    expect(r.channel_unknown).toMatchObject({ ok: false, sqlstate: "22023", detail: "notifying_channel_unknown" });
    expect(r.first).toEqual({
      user_id: managerA.userId,
      org_id: F.orgA,
      topic: TOPIC,
      channel: "email",
      minimum_severity: "warn",
    });
    expect(r.again_id).toBe(r.first_id);
    expect(r.own_rows).toEqual([{ topic: TOPIC, minimum_severity: "critical" }]);
    expect(r.super_admin_subscribes_to_a).toEqual({ ok: true });
    // Own rows only: the super admin reads theirs, not the manager's.
    expect(r.super_admin_reads).toBe(1);
    expect(r.manager_b_reads).toBe(0);
    expect(r.tenant_reads).toBe(0);
    expect(r.no_role_reads).toBe(0);
    expect(r.removed).toBe(true);
    expect(r.removed_again).toBe(false);
    // The super admin's is left.
    expect(r.left).toBe(1);
  });

  it("the guards and keys hold for every writer, the owner included", () => {
    const r = ownerReport<Record<string, StepResult | unknown>>(
      [
        `  INSERT INTO public.notifying_subscriptions (id, user_id, org_id, topic, channel, minimum_severity)
             VALUES ('${F.source2}', '${managerA.userId}', '${F.orgA}', '${TOPIC}', 'email', 'warn');`,
        `  INSERT INTO public.notifying_notices (id, org_id, topic, event, severity, source_id, dedupe_key, facts, labels)
             VALUES ('${F.source}', '${F.orgA}', '${TOPIC}', 'opened', 'warn', '${F.source}', 'k1', '{}', '{}');`,
        `  INSERT INTO public.notifying_deliveries (id, notice_id, org_id, subscription_id, channel)
             VALUES ('${F.mgA}', '${F.source}', '${F.orgA}', '${F.source2}', 'email');`,
        step("sub_org", `UPDATE public.notifying_subscriptions SET org_id = '${F.orgB}' WHERE id = '${F.source2}'`),
        step("sub_user", `UPDATE public.notifying_subscriptions SET user_id = '${managerB.userId}' WHERE id = '${F.source2}'`),
        step("sub_severity", `UPDATE public.notifying_subscriptions SET minimum_severity = 'critical', updated_at = now() WHERE id = '${F.source2}'`),
        step("notice_noop", `UPDATE public.notifying_notices SET event = event WHERE id = '${F.source}'`),
        step("notice_event", `UPDATE public.notifying_notices SET event = 'resolved' WHERE id = '${F.source}'`),
        step("notice_facts", `UPDATE public.notifying_notices SET facts = '{"x": 1}' WHERE id = '${F.source}'`),
        step("delivery_created", `UPDATE public.notifying_deliveries SET created_at = created_at - interval '1 day' WHERE id = '${F.mgA}'`),
        step("delivery_retry", `UPDATE public.notifying_deliveries SET attempt_count = 2, next_retry_at = now() + interval '1 minute', last_error_code = 'email_unreachable' WHERE id = '${F.mgA}'`),
        step("delivery_attempts_down", `UPDATE public.notifying_deliveries SET attempt_count = 1 WHERE id = '${F.mgA}'`),
        step("delivery_settle", `UPDATE public.notifying_deliveries SET status = 'sent', settled_at = now(), last_error_code = NULL WHERE id = '${F.mgA}'`),
        step("delivery_after_settled", `UPDATE public.notifying_deliveries SET status = 'pending', settled_at = NULL WHERE id = '${F.mgA}'`),
        step("failed_without_code", `INSERT INTO public.notifying_deliveries (notice_id, org_id, channel, status, settled_at) VALUES ('${F.source}', '${F.orgA}', 'email', 'failed', now())`),
        step("lease_when_settled", `INSERT INTO public.notifying_deliveries (notice_id, org_id, channel, status, settled_at, lease_expires_at) VALUES ('${F.source}', '${F.orgA}', 'email', 'dropped', now(), now())`),
        step("other_orgs_notice", `INSERT INTO public.notifying_deliveries (notice_id, org_id, channel) VALUES ('${F.source}', '${F.orgB}', 'email')`),
        step("other_orgs_subscription", `INSERT INTO public.notifying_notices (id, org_id, topic, event, severity, source_id, dedupe_key, facts, labels)
             VALUES ('${F.source2}', '${F.orgB}', '${TOPIC}', 'opened', 'warn', '${F.source}', 'k1', '{}', '{}');
           INSERT INTO public.notifying_deliveries (notice_id, org_id, subscription_id, channel) VALUES ('${F.source2}', '${F.orgB}', '${F.source2}', 'email')`),
        step("dedupe", `INSERT INTO public.notifying_notices (org_id, topic, event, severity, source_id, dedupe_key, facts, labels)
             VALUES ('${F.orgA}', '${TOPIC}', 'resolved', 'warn', '${F.source}', 'k1', '{}', '{}')`),
        step("big_facts", `INSERT INTO public.notifying_notices (org_id, topic, event, severity, source_id, dedupe_key, facts, labels)
             VALUES ('${F.orgA}', '${TOPIC}', 'opened', 'warn', '${F.source}', 'k2', jsonb_build_object('x', repeat('a', 2100)), '{}')`),
        step("other_topic", `INSERT INTO public.notifying_notices (org_id, topic, event, severity, source_id, dedupe_key, facts, labels)
             VALUES ('${F.orgA}', 'monitoring.incident', 'opened', 'warn', '${F.source}', 'k3', '{}', '{}')`),
        // The subscription goes: the settled delivery keeps its record with none.
        `  DELETE FROM public.notifying_subscriptions WHERE id = '${F.source2}';`,
        val("after_delete", `SELECT jsonb_build_object('subscription_id', subscription_id, 'status', status) FROM public.notifying_deliveries WHERE id = '${F.mgA}'`),
      ].join("\n"),
    ) as Record<string, StepResult> & { after_delete: unknown };
    const guard = (detail: string) => ({ ok: false, sqlstate: "55000", detail });
    expect(r.sub_org).toMatchObject(guard("notifying_subscription_immutable"));
    expect(r.sub_user).toMatchObject(guard("notifying_subscription_immutable"));
    expect(r.sub_severity).toEqual({ ok: true });
    expect(r.notice_noop).toEqual({ ok: true });
    expect(r.notice_event).toMatchObject(guard("notifying_notice_immutable"));
    expect(r.notice_facts).toMatchObject(guard("notifying_notice_immutable"));
    expect(r.delivery_created).toMatchObject(guard("notifying_delivery_immutable"));
    expect(r.delivery_retry).toEqual({ ok: true });
    expect(r.delivery_attempts_down).toMatchObject(guard("notifying_delivery_attempts"));
    expect(r.delivery_settle).toEqual({ ok: true });
    expect(r.delivery_after_settled).toMatchObject(guard("notifying_delivery_settled"));
    expect(r.failed_without_code).toMatchObject({ ok: false, constraint: "notifying_deliveries_error_when_failed" });
    expect(r.lease_when_settled).toMatchObject({ ok: false, constraint: "notifying_deliveries_lease_while_pending" });
    expect(r.other_orgs_notice).toMatchObject({ ok: false, constraint: "notifying_deliveries_notice_fk" });
    expect(r.other_orgs_subscription).toMatchObject({ ok: false, constraint: "notifying_deliveries_subscription_fk" });
    expect(r.dedupe).toMatchObject({ ok: false, constraint: "notifying_notices_dedupe_key" });
    expect(r.big_facts).toMatchObject({ ok: false, constraint: "notifying_notices_facts_small" });
    expect(r.other_topic).toMatchObject({ ok: false, constraint: "notifying_notices_topic_known" });
    expect(r.after_delete).toEqual({ subscription_id: null, status: "sent" });
  });

  it("fn_notifying_enqueue refuses a call without a live lease of the topic's producer, skips while Notifying is off, fans out by minimum severity, and returns a repeated dedupe key's notice", () => {
    const W = {
      live: "a4680000-0000-4000-9000-000000000001",
      expired: "a4680000-0000-4000-9000-000000000002",
      noRun: "a4680000-0000-4000-9000-000000000003",
      other: "a4680000-0000-4000-9000-000000000004",
      orgOfB: "a4680000-0000-4000-9000-000000000005",
      settled: "a4680000-0000-4000-9000-000000000006",
    };
    const call = (name: string, args: Parameters<typeof enqueue>[0]) =>
      step(name, `PERFORM ${enqueue(args)}`);
    const result = (name: string, args: Parameters<typeof enqueue>[0]) =>
      val(name, `SELECT to_jsonb(e) FROM ${enqueue(args)} e`);
    const r = ownerReport<Record<string, unknown>>(
      [
        worker(W.live, JOB.duty, "installation", null, "10 minutes"),
        // The duty's single worker row is taken, so the expired and run-less
        // leases belong to the producer's organization job, in A.
        worker(W.expired, JOB.orgJob, "org", F.orgA, null),
        `  INSERT INTO public.mgm_worker_runs (worker_id, started_at, lease_expires_at) VALUES ('${W.expired}', now() - interval '2 hours', now() - interval '1 hour');`,
        worker(W.other, JOB.other, "installation", null, "10 minutes"),
        // A run settled before its lease ran out keeps its lease_expires_at
        // (fn_worker_run_settle leaves it), so only its outcome says it is over.
        worker(W.settled, JOB.settled, "installation", null, null),
        `  INSERT INTO public.mgm_worker_runs (worker_id, started_at, lease_expires_at, ended_at, outcome) VALUES ('${W.settled}', now() - interval '1 hour', now() + interval '10 minutes', now(), 'succeeded');`,
        worker(W.orgOfB, JOB.orgJob, "org", F.orgB, "10 minutes"),
        // Subscriptions in A: the manager from warn, the super admin from critical.
        asUser(managerA.userId),
        `  PERFORM public.fn_notifying_subscribe('${F.orgA}', '${TOPIC}', 'email', 'warn');`,
        asUser(superAdmin.userId),
        `  PERFORM public.fn_notifying_subscribe('${F.orgA}', '${TOPIC}', 'email', 'critical');`,
        asOwner,
        call("arguments", { worker: W.live, severity: "loud" }),
        call("arguments_facts", { worker: W.live, facts: `'[1]'::jsonb` }),
        call("no_worker", { worker: W.noRun }),
        call("expired", { worker: W.expired }),
        call("settled", { worker: W.settled }),
        call("other_producer", { worker: W.other }),
        call("org_mismatch", { worker: W.orgOfB, org: F.orgA }),
        call("too_large", { worker: W.live, facts: `jsonb_build_object('x', repeat('a', 2100))` }),
        call("unknown_topic", { worker: W.live, topic: `${PRODUCER}.other` }),
        result("off", { worker: W.live, org: F.orgB }),
        result("org_worker_off", { worker: W.orgOfB, org: F.orgB }),
        val("rows_after_refusals", `SELECT count(*) FROM public.notifying_notices WHERE org_id IN ('${F.orgA}', '${F.orgB}')`),
        result("warn", { worker: W.live, severity: "warn" }),
        result("warn_again", { worker: W.live, severity: "warn", event: "resolved" }),
        result("critical", { worker: W.live, severity: "critical", event: "escalated", dedupe: `${F.source}:escalated` }),
        result("info", { worker: W.live, severity: "info", event: "resolved", dedupe: `${F.source}:resolved` }),
        val("notices", `SELECT count(*) FROM public.notifying_notices WHERE org_id = '${F.orgA}'`),
        val("deliveries", `SELECT jsonb_agg(jsonb_build_object('event', n.event, 'user', s.user_id, 'status', d.status, 'channel', d.channel) ORDER BY n.event, s.minimum_severity)
             FROM public.notifying_deliveries d JOIN public.notifying_notices n ON n.id = d.notice_id JOIN public.notifying_subscriptions s ON s.id = d.subscription_id
            WHERE d.org_id = '${F.orgA}'`),
        val("stored_notice", `SELECT jsonb_build_object('event', event, 'severity', severity, 'facts', facts, 'labels', labels) FROM public.notifying_notices WHERE org_id = '${F.orgA}' AND dedupe_key = '${F.source}:opened'`),
        // Health and counts, read as the manager of A.
        asUser(managerA.userId),
        val("health", `SELECT jsonb_agg(to_jsonb(h) - 'oldest_pending_at') FROM public.fn_notifying_health('${F.orgA}') h`),
        // Just handed over, so due now and not overdue: no time (20261209130000 header item 12;
        // notifying_deliver.test.ts pins when one is overdue).
        val("health_has_oldest", `SELECT bool_or(oldest_pending_at IS NOT NULL) FROM public.fn_notifying_health('${F.orgA}')`),
        val("counts", `SELECT jsonb_agg(to_jsonb(c)) FROM public.fn_notifying_source_counts('${F.orgA}', '${TOPIC}', '${F.source}') c`),
        // Another organization's source is not found through one's own.
        asUser(managerB.userId),
        val("counts_from_b", `SELECT count(*) FROM public.fn_notifying_source_counts('${F.orgB}', '${TOPIC}', '${F.source}')`),
        // A manager removed from A no longer counts as a subscriber (the re-check).
        asOwner,
        `  DELETE FROM public.user_roles WHERE user_id = '${managerA.userId}';`,
        asUser(superAdmin.userId),
        val("subscribers_after_removal", `SELECT subscribers FROM public.fn_notifying_health('${F.orgA}')`),
      ].join("\n"),
    );
    const refused = (sqlstate: string, detail: string) => ({ ok: false, sqlstate, detail });
    expect(r.arguments).toMatchObject(refused("22023", "notifying_enqueue_arguments"));
    expect(r.arguments_facts).toMatchObject(refused("22023", "notifying_enqueue_arguments"));
    expect(r.no_worker).toMatchObject(refused("55000", "notifying_no_live_lease"));
    expect(r.expired).toMatchObject(refused("55000", "notifying_no_live_lease"));
    expect(r.settled).toMatchObject(refused("55000", "notifying_no_live_lease"));
    expect(r.other_producer).toMatchObject(refused("42501", "notifying_not_producer"));
    expect(r.org_mismatch).toMatchObject(refused("42501", "notifying_worker_org_mismatch"));
    expect(r.too_large).toMatchObject(refused("54000", "notifying_notice_too_large"));
    expect(r.unknown_topic).toMatchObject(refused("22023", "notifying_topic_unknown"));
    // Notifying is off for B: nothing is written and nothing raised.
    expect(r.off).toEqual({ disposition: "skipped", notice_id: null, deliveries: 0 });
    expect(r.org_worker_off).toEqual({ disposition: "skipped", notice_id: null, deliveries: 0 });
    expect(r.rows_after_refusals).toBe(0);
    // warn reaches the manager (from warn) and not the super admin (from critical).
    expect(r.warn).toMatchObject({ disposition: "stored", deliveries: 1 });
    // The same dedupe key, whatever else differs: the stored notice, nothing written.
    expect(r.warn_again).toEqual({ disposition: "existing", notice_id: (r.warn as { notice_id: string }).notice_id, deliveries: 0 });
    expect(r.critical).toMatchObject({ disposition: "stored", deliveries: 2 });
    expect(r.info).toMatchObject({ disposition: "stored", deliveries: 0 });
    expect(r.notices).toBe(3);
    expect(r.deliveries).toEqual([
      { event: "escalated", user: superAdmin.userId, status: "pending", channel: "email" },
      { event: "escalated", user: managerA.userId, status: "pending", channel: "email" },
      { event: "opened", user: managerA.userId, status: "pending", channel: "email" },
    ]);
    expect(r.stored_notice).toEqual({ event: "opened", severity: "warn", facts: { level: 1 }, labels: { name: "Site" } });
    expect(r.health).toEqual([
      { topic: TOPIC, subscribers: 2, pending: 3, failed_last_7_days: 0, last_sent_at: null },
    ]);
    expect(r.health_has_oldest).toBe(false);
    expect(r.counts).toEqual([
      { event: "escalated", notices: 1, pending: 2, sent: 0, failed: 0, dropped: 0 },
      { event: "opened", notices: 1, pending: 1, sent: 0, failed: 0, dropped: 0 },
      { event: "resolved", notices: 1, pending: 0, sent: 0, failed: 0, dropped: 0 },
    ]);
    expect(r.counts_from_b).toBe(0);
    expect(r.subscribers_after_removal).toBe(1);
  });

  it("a subscription deleted while fn_notifying_enqueue fans out is skipped, not a foreign-key error that rolls the producer back", async () => {
    // Two connections need a committed subscription, which needs the test
    // topic in the committed CHECKs, so this case commits it and puts the
    // CHECKs back as they were in `finally`. The rls project runs its files
    // one at a time (vitest.config.ts), so no other file sees the test topic.
    const SUB = {
      gone: "a4680000-0000-4000-9100-000000000001",
      kept: "a4680000-0000-4000-9100-000000000002",
    };
    const LIVE = "a4680000-0000-4000-9100-000000000003";
    const defs = ownerRows<{ conrelid: string; conname: string; def: string }>(
      `SELECT conrelid::regclass::text AS conrelid, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname IN ('notifying_subscriptions_topic_known', 'notifying_notices_topic_known') ORDER BY conname`,
    );
    expect(defs).toHaveLength(2);
    try {
      const setup = runAsDatabaseOwner(
        [
          "DO $setup$",
          "BEGIN",
          WITH_TEST_TOPIC,
          `  INSERT INTO public.notifying_subscriptions (id, user_id, org_id, topic, channel, minimum_severity) VALUES
               ('${SUB.gone}', '${managerA.userId}', '${F.orgA}', '${TOPIC}', 'email', 'warn'),
               ('${SUB.kept}', '${superAdmin.userId}', '${F.orgA}', '${TOPIC}', 'email', 'warn');`,
          "END",
          "$setup$",
        ].join("\n"),
      );
      expect(setup.ok, setup.output).toBe(true);

      // The holder deletes one subscription and commits only once the
      // enqueue below waits on it; the enqueue's snapshot still sees the row.
      const { holder, contender } = await raceAgainstHeldTransaction(
        `  DELETE FROM public.notifying_subscriptions WHERE id = '${SUB.gone}';`,
        async () =>
          runAsDatabaseOwner(
            [
              "DO $enqueue$",
              "DECLARE v_res jsonb := '{}'; v_out jsonb; v_state text; v_con text;",
              "BEGIN",
              `  EXECUTE $ddl$${TEST_SPEC}$ddl$;`,
              worker(LIVE, JOB.duty, "installation", null, "10 minutes"),
              "  BEGIN",
              `    SELECT to_jsonb(e) INTO v_out FROM ${enqueue({ worker: LIVE })} e;`,
              "    v_res := v_res || jsonb_build_object('enqueue', v_out);",
              "  EXCEPTION WHEN OTHERS THEN",
              "    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_con = CONSTRAINT_NAME;",
              "    v_res := v_res || jsonb_build_object('enqueue', jsonb_build_object('sqlstate', v_state, 'constraint', v_con));",
              "  END;",
              val("deliveries", `SELECT jsonb_agg(subscription_id) FROM public.notifying_deliveries WHERE org_id = '${F.orgA}'`),
              "  RAISE EXCEPTION 'REPORT|%', v_res;",
              "END",
              "$enqueue$",
            ].join("\n"),
          ),
      );
      expect(holder.ok, holder.output).toBe(true);
      const match = /REPORT\|(.*)/.exec(contender.output);
      expect(match, contender.output).not.toBeNull();
      const r = JSON.parse(match![1]) as { enqueue: unknown; deliveries: unknown };
      expect(r.enqueue).toMatchObject({ disposition: "stored", deliveries: 1 });
      expect(r.deliveries).toEqual([SUB.kept]);
    } finally {
      const restore = runAsDatabaseOwner(
        [
          "DO $restore$",
          "BEGIN",
          `  DELETE FROM public.notifying_subscriptions WHERE org_id = '${F.orgA}' AND topic = '${TOPIC}';`,
          `  DELETE FROM public.notifying_notices WHERE org_id = '${F.orgA}' AND topic = '${TOPIC}';`,
          ...defs.map(
            (d) =>
              `  ALTER TABLE ${d.conrelid} DROP CONSTRAINT IF EXISTS ${d.conname};\n` +
              `  ALTER TABLE ${d.conrelid} ADD CONSTRAINT ${d.conname} ${d.def};`,
          ),
          "END",
          "$restore$",
        ].join("\n"),
      );
      expect(restore.ok, restore.output).toBe(true);
    }
  });

  // MON 5's hand-over (fn_monitoring_apply calling fn_notifying_enqueue as its
  // owner, under a live lease, with monitoring.incident in both topic CHECKs)
  // is tested in monitoring_evaluate.test.ts: stored with Notifying on and
  // skipped with it off, rolled back with a refused transition, and refused
  // without a live lease. A worker of another job is refused by
  // fn_worker_lease_live's job check (worker_lease.test.ts). If the hand-over
  // moves out of fn_monitoring_apply, test it here again.
});
