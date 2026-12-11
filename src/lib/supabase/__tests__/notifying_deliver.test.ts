/**
 * notifying_deliver.test.ts (migration 20261209130000)
 *
 * Notifying's delivery job (#469, NTF 2; RFC #454 § 4.5, § 4.7, § 4.9, § 5.2,
 * § 5.4, § 6), against a live local Supabase:
 *   - the job: fn_worker_job_spec answers notifying-deliver as WORKER_JOBS
 *     has it; its one worker, a duty, with its 'created' event; its cron
 *     entry every minute, and the function it calls, which refuses while
 *     Vault has no URL or secret and otherwise queues a POST with the
 *     scheduler's header and no Authorization header;
 *   - definitions and privileges: the four worker functions SECURITY
 *     DEFINER, owned by postgres, pinned, executable by service_role alone,
 *     the cron function by no role; through the database API anon, a
 *     signed-in person and an agent token refused all of them, the service
 *     role refused the cron function and answered by the lease check;
 *   - fn_notifying_claim: the staff re-check (a manager, a super admin, a
 *     manager of another organization, a tenant-only person, a gone
 *     subscription), addresses only for claimed deliveries, the attempt and
 *     the delivery lease, the hold-back of one subscriber's later notice
 *     about one source, nothing while Notifying is off, deliveries from
 *     before Notifying was last turned on dropped, attempts used up, its
 *     refusals and the lease check;
 *   - fn_notifying_settle: sent, the retry backoff, failed for good after
 *     the 8th attempt, failed, dropped, and its refusals in order;
 *   - fn_notifying_due: organizations where Notifying is on, oldest first,
 *     held-back deliveries not counted, `overdue` past ten minutes (and
 *     fn_notifying_health's oldest_pending_at agreeing with it for a delivery
 *     in its backoff, due ten minutes exactly or more, held back, or leased),
 *     and
 *     `failing` for an organization whose pending delivery's last attempt
 *     failed more than ten minutes after its creation, with nothing sent
 *     there lately, though nothing is claimable;
 *   - fn_notifying_prune: settled notices older than 400 days deleted with
 *     their deliveries, an organization's with Notifying off included
 *     (decided on #454), a notice with a pending delivery kept; pending
 *     deliveries dropped where Notifying has been off 7 days, and kept where
 *     it has been off less, is on, or holds a live lease.
 *
 * No topic is registered yet (MON 5 adds monitoring.incident), so both topic
 * CHECKs list none and no notice can be committed. Every case that needs a
 * notice runs in an owner block that re-issues the CHECKs with a test topic,
 * leases a run of the job's real worker with fn_worker_lease, calls the
 * functions, and ends by raising its report, so nothing it did, the CHECKs,
 * the lease and its run included, is kept. The organizations, their
 * plugins and the people are committed fixtures, as notifying_records.test.ts
 * commits its own.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { WORKER_JOBS } from "@/lib/runtime/worker-jobs";
import {
  assertEnvironmentReady,
  shouldSkip,
  serviceClient,
  cleanupTestData,
  createTestUser,
  runAsDatabaseOwner,
  clientAs,
  mintAgentJwt,
  mintUserJwt,
  LOCAL_SUPABASE_URL,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[notifying_deliver] SKIP_RLS_TESTS=1 — skipping suite.");
}

const F = {
  /** Notifying on. */
  orgA: "a4690000-0000-4000-8000-00000000000a",
  /** Notifying off, no state row (the default). */
  orgB: "a4690000-0000-4000-8000-00000000000b",
  /** Notifying on, a second organization for the order of fn_notifying_due. */
  orgC: "a4690000-0000-4000-8000-00000000000c",
  communityA: "a4690000-0000-4000-8001-00000000000a",
  mgA: "a4690000-0000-4000-8002-00000000000a",
  tenantA: "a4690000-0000-4000-8005-00000000000a",
  source: "a4690000-0000-4000-8009-000000000001",
  source2: "a4690000-0000-4000-8009-000000000002",
};

const STAMP = Date.now();
const EMAIL = {
  managerA: `deliver-mgr-a-${STAMP}@test.local`,
  managerB: `deliver-mgr-b-${STAMP}@test.local`,
  superAdmin: `deliver-sa-${STAMP}@test.local`,
  tenant: `deliver-tenant-${STAMP}@test.local`,
};

const JOB = "notifying-deliver";
/** A test topic in a namespace no plugin has. */
const TOPIC = "zzdeliver.test";

const WITH_TEST_TOPIC = ["notifying_subscriptions", "notifying_notices"]
  .map(
    (table) =>
      `  ALTER TABLE public.${table} DROP CONSTRAINT ${table}_topic_known;\n` +
      `  ALTER TABLE public.${table} ADD CONSTRAINT ${table}_topic_known CHECK (topic = ANY (ARRAY['${TOPIC}']::TEXT[]));`,
  )
  .join("\n");

const WORKER_FUNCTIONS = ["fn_notifying_claim", "fn_notifying_due", "fn_notifying_prune", "fn_notifying_settle"];

let managerA: TestUser;
let managerB: TestUser;
let superAdmin: TestUser;
let tenantUser: TestUser;

// ── Helpers ─────────────────────────────────────────────────────────────

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[notifying_deliver] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

/**
 * Runs PL/pgSQL as the owner with the test topic known and a run of the
 * job's worker leased into v_w (the worker) and v_run (the run), in a block
 * that always ends by raising its report, so nothing it did is kept.
 */
function ownerReport<T>(body: string, declare = ""): T {
  const result = runAsDatabaseOwner(
    [
      "DO $report$",
      `DECLARE v_res jsonb := '{}'; v_state text; v_detail text; v_msg text; v_w uuid; v_run uuid; v_l record; v_x text; ${declare}`,
      "BEGIN",
      WITH_TEST_TOPIC,
      `  SELECT l.* INTO v_l FROM public.fn_worker_lease('${JOB}', 45) l;`,
      "  IF v_l.status <> 'leased' THEN RAISE EXCEPTION 'REPORT|%', jsonb_build_object('lease', v_l.status); END IF;",
      "  v_w := v_l.worker_id; v_run := v_l.run_id;",
      body,
      "  RAISE EXCEPTION 'REPORT|%', v_res;",
      "END",
      "$report$",
    ].join("\n"),
  );
  const match = /REPORT\|(.*)/.exec(result.output);
  if (!match) throw new Error(`[notifying_deliver] owner report failed: ${result.output}`);
  return JSON.parse(match[1]) as T;
}

interface StepResult {
  ok: boolean;
  sqlstate?: string;
  detail?: string | null;
  message?: string;
}

/** PL/pgSQL that runs `sql` in a sub-transaction and records how it ended in `v_res` under `name`. */
function step(name: string, sql: string): string {
  return [
    "  BEGIN",
    `    ${sql};`,
    `    v_res := v_res || jsonb_build_object('${name}', jsonb_build_object('ok', true));`,
    "  EXCEPTION WHEN OTHERS THEN",
    "    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_detail = PG_EXCEPTION_DETAIL, v_msg = MESSAGE_TEXT;",
    `    v_res := v_res || jsonb_build_object('${name}', jsonb_build_object('ok', false, 'sqlstate', v_state, 'detail', v_detail, 'message', v_msg));`,
    "  END;",
  ].join("\n");
}

/** PL/pgSQL that records the value of `expr` in `v_res` under `name`. */
function val(name: string, expr: string): string {
  return `  v_res := v_res || jsonb_build_object('${name}', to_jsonb((${expr})));`;
}

const id = (n: number) => `a4690000-0000-4000-8010-${String(n).padStart(12, "0")}`;

/** A subscription of `user` to the test topic in `org`, inserted as the owner. */
const sub = (n: number, user: string, org = F.orgA, minimum = "info") =>
  `  INSERT INTO public.notifying_subscriptions (id, user_id, org_id, topic, channel, minimum_severity)
     VALUES ('${id(n)}', '${user}', '${org}', '${TOPIC}', 'email', '${minimum}');`;

/** A notice of the test topic, `minutes` old. */
const notice = (n: number, opts: { org?: string; event?: string; source?: string; age?: string } = {}) =>
  `  INSERT INTO public.notifying_notices (id, org_id, topic, event, severity, source_id, dedupe_key, facts, labels, created_at)
     VALUES ('${id(n)}', '${opts.org ?? F.orgA}', '${TOPIC}', '${opts.event ?? "opened"}', 'warn', '${opts.source ?? F.source}',
             'k${n}', '{"level": 1}', '{"name": "Site"}', now() - interval '${opts.age ?? "1 minute"}');`;

/** A delivery of notice `noticeN` to subscription `subN` (or none), created and due `age` ago unless given. */
const delivery = (
  n: number,
  noticeN: number,
  subN: number | null,
  opts: { org?: string; age?: string; due?: string; status?: string; settled?: boolean; attempts?: number; lease?: string; error?: string } = {},
) => {
  const age = opts.age ?? "1 minute";
  const settled = opts.settled ? `now() - interval '${age}' + interval '1 minute'` : "NULL";
  const code = opts.error ? `'${opts.error}'` : opts.status === "failed" ? "'email_rejected'" : "NULL";
  return `  INSERT INTO public.notifying_deliveries (id, notice_id, org_id, subscription_id, channel, status, attempt_count,
       next_retry_at, lease_expires_at, last_error_code, created_at, settled_at)
     VALUES ('${id(n)}', '${id(noticeN)}', '${opts.org ?? F.orgA}', ${subN === null ? "NULL" : `'${id(subN)}'`}, 'email',
             '${opts.status ?? "pending"}', ${opts.attempts ?? 0}, now() - interval '${opts.due ?? age}',
             ${opts.lease ? `now() + interval '${opts.lease}'` : "NULL"}, ${code}, now() - interval '${age}', ${settled});`;
};

/** fn_notifying_claim's rows, in order, as v_res[name]. */
const claim = (name: string, org = F.orgA, limit = 10) =>
  `  v_res := v_res || jsonb_build_object('${name}', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
       'disposition', c.disposition, 'delivery', right(c.delivery_id::text, 2), 'code', c.error_code,
       'attempt', c.attempt_count, 'event', c.event, 'address', c.address, 'org_name', c.organization_name,
       'facts', c.facts, 'labels', c.labels)), '[]'::jsonb)
     FROM public.fn_notifying_claim(v_w, v_run, '${org}', ${limit}) c));`;

/** A delivery's state, as v_res[name]. */
const state = (name: string, n: number) =>
  `  v_res := v_res || jsonb_build_object('${name}', (SELECT jsonb_build_object('status', d.status, 'attempts', d.attempt_count,
       'code', d.last_error_code, 'leased', d.lease_expires_at IS NOT NULL,
       'lease_is_runs', d.lease_expires_at = (SELECT r.lease_expires_at FROM public.mgm_worker_runs r WHERE r.id = v_run),
       'settled', d.settled_at IS NOT NULL, 'retry_minutes', round(EXTRACT(EPOCH FROM d.next_retry_at - now()) / 60))
     FROM public.notifying_deliveries d WHERE d.id = '${id(n)}'));`;

const settle = (outcome: string, n: number, code: string | null = null) =>
  `public.fn_notifying_settle(v_w, v_run, '${id(n)}', '${outcome}', ${code === null ? "NULL" : `'${code}'`})`;

/** Due again now (the guard lets next_retry_at change while pending). */
const dueNow = (n: number) => `  UPDATE public.notifying_deliveries SET next_retry_at = now() WHERE id = '${id(n)}';`;

/** A plugin audit row for Notifying in `org`, `age` ago. */
const audit = (org: string, previous: string, next: boolean, age: string) =>
  `  INSERT INTO public.mgm_plugin_audit_log (org_id, plugin_name, action, previous_enabled, new_enabled, created_at)
     VALUES ('${org}', 'notifying', '${next ? "enabled" : "disabled"}', ${previous}, ${next}, now() - interval '${age}');`;

function anonClient(): SupabaseClient {
  return createClient(LOCAL_SUPABASE_URL, testAnonKey()!, { auth: { persistSession: false, autoRefreshToken: false } });
}

function expectApiRoleRefused(error: { code?: string; message?: string } | null, what: string): void {
  expect(error, what).not.toBeNull();
  expect(
    error?.code === "42501" || error?.message?.toLowerCase().includes("permission denied") || error?.code === "PGRST202",
    `${what}: ${error?.code} ${error?.message}`,
  ).toBe(true);
}

async function insertOrThrow(client: SupabaseClient, table: string, rows: Record<string, unknown> | Record<string, unknown>[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await client.from(table).insert(rows as any);
  if (error) throw new Error(`[notifying_deliver] fixture insert failed on ${table}: ${error.message}`);
}

async function cleanupFixtures(): Promise<void> {
  await cleanupTestData({ orgIds: [F.orgA, F.orgB, F.orgC], userEmails: Object.values(EMAIL) });
}

desc("20261209130000_notifying_deliver.sql", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(svc, "organizations", [
      { id: F.orgA, name: "Deliver Org A" },
      { id: F.orgB, name: "Deliver Org B" },
      { id: F.orgC, name: "Deliver Org C" },
    ]);
    await insertOrThrow(svc, "communities", { id: F.communityA, org_id: F.orgA, name: "Deliver Comm A" });
    await insertOrThrow(svc, "microgrids", {
      id: F.mgA,
      community_id: F.communityA,
      name: "Deliver MG A",
      currency: "UGX",
      timezone: "Africa/Kampala",
    });
    await insertOrThrow(svc, "tenants", {
      id: F.tenantA,
      microgrid_id: F.mgA,
      display_name: "Deliver Tenant",
      primary_phone: "+256700000469",
    });
    // Notifying on for A and C; B has no row, so it is off (the default).
    await insertOrThrow(svc, "mgm_plugins", [
      { org_id: F.orgA, plugin_name: "notifying", version: "0.1.0", enabled: true },
      { org_id: F.orgC, plugin_name: "notifying", version: "0.1.0", enabled: true },
    ]);

    managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: F.orgA });
    managerB = await createTestUser({ email: EMAIL.managerB, role: "org_manager", scopeId: F.orgB });
    superAdmin = await createTestUser({ email: EMAIL.superAdmin, role: "super_admin" });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: F.tenantA });
  }, 180_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  // ── The job, its worker and its cron entry ─────────────────────────────

  it("fn_worker_job_spec answers notifying-deliver as WORKER_JOBS has it", () => {
    const entry = WORKER_JOBS[JOB];
    expect(
      ownerRows<Record<string, unknown>>(`SELECT s.* FROM public.fn_worker_job_spec('${JOB}') s`),
    ).toEqual([
      {
        plugin: entry.plugin,
        scope: entry.scope,
        kind: entry.kind,
        failure_limit: entry.failureLimit,
        while_off: entry.whileOff,
      },
    ]);
  });

  it("has one worker, a duty, with one 'created' event and no actor", () => {
    const rows = ownerRows<Record<string, unknown>>(
      `SELECT w.scope_type, w.org_id, w.label, w.ended_at, w.created_by,
              (SELECT jsonb_agg(jsonb_build_object('action', e.action, 'actor', e.actor_user_id)) FROM public.mgm_worker_events e
                WHERE e.worker_id = w.id AND e.action = 'created') AS created
         FROM public.mgm_workers w WHERE w.job = '${JOB}'`,
    );
    expect(rows).toEqual([
      {
        scope_type: "installation",
        org_id: null,
        label: "Notifying: send notices",
        ended_at: null,
        created_by: null,
        created: [{ action: "created", actor: null }],
      },
    ]);
  });

  it("schedules mgm-notifying-deliver every minute, calling fn_notifying_deliver_post", () => {
    expect(
      ownerRows<Record<string, unknown>>(
        `SELECT schedule, command, active, username FROM cron.job WHERE jobname = 'mgm-notifying-deliver'`,
      ),
    ).toEqual([
      {
        schedule: WORKER_JOBS[JOB].schedule,
        command: "SELECT public.fn_notifying_deliver_post()",
        active: true,
        username: "postgres",
      },
    ]);
  });

  it("the cron function refuses while Vault lacks the URL or the secret, and otherwise queues a POST with the scheduler's header and no Authorization", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        "  DELETE FROM vault.secrets WHERE name IN ('mgm_notifying_deliver_url', 'mgm_scheduler_secret');",
        step("none", "PERFORM public.fn_notifying_deliver_post()"),
        "  PERFORM vault.create_secret('https://mgm.example.test/api/workers/notifying-deliver', 'mgm_notifying_deliver_url');",
        step("url_only", "PERFORM public.fn_notifying_deliver_post()"),
        "  PERFORM vault.create_secret('   ', 'mgm_scheduler_secret');",
        step("blank_secret", "PERFORM public.fn_notifying_deliver_post()"),
        "  DELETE FROM vault.secrets WHERE name = 'mgm_scheduler_secret';",
        "  PERFORM vault.create_secret('test-scheduler-secret', 'mgm_scheduler_secret');",
        "  SELECT public.fn_notifying_deliver_post() INTO v_x;",
        val(
          "queued",
          `(SELECT jsonb_build_object('method', q.method, 'url', q.url, 'secret', q.headers->>'x-mgm-scheduler-secret',
             'authorization', q.headers ? 'Authorization', 'body', convert_from(q.body, 'utf8'), 'timeout', q.timeout_milliseconds)
             FROM net.http_request_queue q WHERE q.id = v_x::bigint)`,
        ),
      ].join("\n"),
    );
    const refusal = { ok: false, sqlstate: "55000", detail: "notifying_deliver_not_configured" };
    expect(r.none).toMatchObject(refusal);
    expect(r.url_only).toMatchObject(refusal);
    expect(r.blank_secret).toMatchObject(refusal);
    expect(r.queued).toEqual({
      method: "POST",
      url: "https://mgm.example.test/api/workers/notifying-deliver",
      secret: "test-scheduler-secret",
      authorization: false,
      body: "{}",
      timeout: 55000,
    });
  });

  // ── Definitions and privileges ─────────────────────────────────────────

  it("the worker functions are SECURITY DEFINER, owned by postgres, pinned, and executable by service_role alone; the cron function by no role", () => {
    const rows = ownerRows<Record<string, unknown>>(
      `SELECT p.proname AS fn, p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner, p.proconfig::text AS config,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
              has_function_privilege('mgm_agent', p.oid, 'EXECUTE') AS mgm_agent,
              EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public
         FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN (${[...WORKER_FUNCTIONS, "fn_notifying_deliver_post"].map((f) => `'${f}'`).join(", ")})
        ORDER BY p.proname`,
    );
    const pinned = { definer: true, owner: "postgres", config: "{\"search_path=public, pg_temp\"}", anon: false, authenticated: false, mgm_agent: false, public: false };
    expect(rows).toEqual([
      { fn: "fn_notifying_claim", ...pinned, service_role: true },
      { fn: "fn_notifying_deliver_post", ...pinned, service_role: false },
      { fn: "fn_notifying_due", ...pinned, service_role: true },
      { fn: "fn_notifying_prune", ...pinned, service_role: true },
      { fn: "fn_notifying_settle", ...pinned, service_role: true },
    ]);
  });

  it("through the database API: anon, a signed-in person and an agent token are refused every function; the service role the cron function, and the others answer it by the lease check", async () => {
    const someone = crypto.randomUUID();
    const w = crypto.randomUUID();
    const run = crypto.randomUUID();
    const calls: [string, Record<string, unknown>][] = [
      ["fn_notifying_due", { _worker: w, _run: run }],
      ["fn_notifying_claim", { _worker: w, _run: run, _org: F.orgA, _limit: 5 }],
      ["fn_notifying_settle", { _worker: w, _run: run, _delivery: crypto.randomUUID(), _outcome: "sent" }],
      ["fn_notifying_prune", { _worker: w, _run: run }],
    ];
    const callers: [string, SupabaseClient][] = [
      ["anon", anonClient()],
      ["authenticated", clientAs(await mintUserJwt(someone))],
      ["manager", managerA.client],
      ["agent", clientAs(await mintAgentJwt(someone))],
    ];
    for (const [who, client] of callers) {
      for (const [fn, args] of calls) expectApiRoleRefused((await client.rpc(fn, args)).error, `${who} ${fn}`);
      expectApiRoleRefused((await client.rpc("fn_notifying_deliver_post", {})).error, `${who} fn_notifying_deliver_post`);
    }
    const svc = await serviceClient();
    for (const [fn, args] of calls) {
      const { error } = await svc.rpc(fn, args);
      expect(error?.details, `service_role ${fn}: ${error?.message}`).toBe("worker_lease_not_live");
    }
    expectApiRoleRefused((await svc.rpc("fn_notifying_deliver_post", {})).error, "service_role fn_notifying_deliver_post");
  });

  // ── fn_notifying_claim ─────────────────────────────────────────────────

  it("claims a staff recipient's delivery with their address, and drops a gone subscription, another organization's manager and a tenant-only person", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        sub(1, managerA.userId),
        sub(2, superAdmin.userId),
        sub(3, managerB.userId),
        sub(4, tenantUser.userId),
        notice(10, { age: "5 minutes" }),
        delivery(21, 10, 1),
        delivery(22, 10, 2),
        delivery(23, 10, 3),
        delivery(24, 10, 4),
        delivery(25, 10, null),
        claim("first"),
        state("claimed", 21),
        state("dropped", 23),
        claim("again"),
      ].join("\n"),
    );
    const byDelivery = Object.fromEntries((r.first as { delivery: string }[]).map((row) => [row.delivery, row]));
    expect(byDelivery["21"]).toEqual({
      disposition: "claimed",
      delivery: "21",
      code: null,
      attempt: 1,
      event: "opened",
      address: EMAIL.managerA,
      org_name: "Deliver Org A",
      facts: { level: 1 },
      labels: { name: "Site" },
    });
    expect(byDelivery["22"]).toMatchObject({ disposition: "claimed", address: EMAIL.superAdmin });
    const dropped = (code: string, attempt = 0) => ({
      disposition: "dropped", code, attempt, event: null, address: null, org_name: null, facts: null, labels: null,
    });
    expect(byDelivery["23"]).toMatchObject(dropped("recipient_not_staff"));
    expect(byDelivery["24"]).toMatchObject(dropped("recipient_not_staff"));
    expect(byDelivery["25"]).toMatchObject(dropped("subscription_gone"));
    expect(r.claimed).toEqual({ status: "pending", attempts: 1, code: null, leased: true, lease_is_runs: true, settled: false, retry_minutes: -1 });
    expect(r.dropped).toMatchObject({ status: "dropped", code: "recipient_not_staff", leased: false, settled: true });
    // Leased deliveries are not claimed again, and settled ones are gone from the claim.
    expect(r.again).toEqual([]);
  });

  it("drops a delivery whose recipient lost their staff row since it was handed over", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        sub(1, managerA.userId),
        notice(10),
        delivery(21, 10, 1),
        `  DELETE FROM public.user_roles WHERE user_id = '${managerA.userId}';`,
        claim("claim"),
      ].join("\n"),
    );
    expect(r.claim).toMatchObject([{ disposition: "dropped", delivery: "21", code: "recipient_not_staff", address: null }]);
  });

  it("holds a subscriber's later notice about one source until the earlier one is settled, and claims in the notices' order", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        sub(1, managerA.userId),
        sub(2, superAdmin.userId),
        notice(10, { event: "opened", age: "5 minutes" }),
        notice(11, { event: "resolved", age: "3 minutes" }),
        notice(12, { event: "opened", source: F.source2, age: "4 minutes" }),
        delivery(21, 10, 1, { age: "5 minutes" }),
        delivery(22, 11, 1, { age: "3 minutes" }),
        delivery(23, 12, 1, { age: "4 minutes" }),
        // The super admin's opened delivery was sent: their resolved one is free.
        delivery(24, 10, 2, { age: "5 minutes", status: "sent", settled: true }),
        delivery(25, 11, 2, { age: "3 minutes" }),
        claim("first"),
        `  PERFORM ${settle("retry", 21, "email_unreachable")};`,
        dueNow(21),
        claim("while_retrying"),
        `  PERFORM ${settle("retry", 21, "email_unreachable")};`,
        claim("in_backoff"),
        dueNow(21),
        claim("again"),
        `  PERFORM ${settle("failed", 21, "notice_invalid")};`,
        claim("after_failed"),
      ].join("\n"),
    );
    const order = (rows: unknown) => (rows as { delivery: string; disposition: string }[]).map((row) => `${row.delivery}:${row.disposition}`);
    expect(order(r.first)).toEqual(["21:claimed", "23:claimed", "25:claimed"]);
    // 22 (resolved) waits on 21 (opened) of the same subscriber and source, whatever 21's state.
    expect(order(r.while_retrying)).toEqual(["21:claimed"]);
    expect(order(r.in_backoff)).toEqual([]);
    expect(order(r.again)).toEqual(["21:claimed"]);
    expect(order(r.after_failed)).toEqual(["22:claimed"]);
  });

  it("claims nothing and writes nothing while Notifying is off for the organization", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        sub(1, managerB.userId, F.orgB),
        notice(10, { org: F.orgB }),
        delivery(21, 10, 1, { org: F.orgB }),
        claim("claim", F.orgB),
        state("after", 21),
      ].join("\n"),
    );
    expect(r.claim).toEqual([]);
    expect(r.after).toMatchObject({ status: "pending", attempts: 0, leased: false });
  });

  it("drops deliveries created before Notifying was last turned on, and claims those after", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        sub(1, managerA.userId),
        notice(10, { age: "3 hours" }),
        notice(11, { age: "10 minutes", source: F.source2 }),
        // Between the turn-on (1 hour ago) and the re-save (30 minutes ago):
        // dropped if a re-save counted as turning it on.
        notice(12, { age: "45 minutes", source: "a4690000-0000-4000-8009-000000000003" }),
        delivery(21, 10, 1, { age: "3 hours" }),
        delivery(22, 11, 1, { age: "10 minutes" }),
        delivery(23, 12, 1, { age: "45 minutes" }),
        audit(F.orgA, "NULL", true, "4 hours"),
        audit(F.orgA, "true", false, "2 hours"),
        audit(F.orgA, "false", true, "1 hour"),
        // A re-save while on moves nothing.
        audit(F.orgA, "true", true, "30 minutes"),
        claim("claim"),
        state("dropped", 21),
      ].join("\n"),
    );
    expect(r.claim).toMatchObject([
      { disposition: "dropped", delivery: "21", code: "notifying_turned_on_since", address: null },
      { disposition: "claimed", delivery: "23" },
      { disposition: "claimed", delivery: "22" },
    ]);
    expect(r.dropped).toMatchObject({ status: "dropped", code: "notifying_turned_on_since", settled: true });
  });

  it("claims none of more than 500 deliveries from before the turn-on, though one call drops only 500", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        sub(1, managerA.userId),
        // 501 deliveries from before the turn-on, each of its own notice and source.
        `  INSERT INTO public.notifying_notices (id, org_id, topic, event, severity, source_id, dedupe_key, facts, labels, created_at)
     SELECT gen_random_uuid(), '${F.orgA}', '${TOPIC}', 'opened', 'warn', gen_random_uuid(), 'old' || g,
            '{"level": 1}', '{"name": "Site"}', now() - interval '3 hours'
       FROM generate_series(1, 501) g;`,
        `  INSERT INTO public.notifying_deliveries (notice_id, org_id, subscription_id, channel, status, attempt_count, next_retry_at, created_at)
     SELECT n.id, n.org_id, '${id(1)}', 'email', 'pending', 0, n.created_at, n.created_at
       FROM public.notifying_notices n WHERE n.org_id = '${F.orgA}' AND n.dedupe_key LIKE 'old%';`,
        notice(11, { age: "10 minutes", source: F.source2 }),
        delivery(22, 11, 1, { age: "10 minutes" }),
        audit(F.orgA, "NULL", true, "4 hours"),
        audit(F.orgA, "true", false, "2 hours"),
        audit(F.orgA, "false", true, "1 hour"),
        `  v_res := v_res || jsonb_build_object('claim', (SELECT jsonb_build_object(
       'dropped', count(*) FILTER (WHERE c.disposition = 'dropped'),
       'claimed', COALESCE(jsonb_agg(right(c.delivery_id::text, 2)) FILTER (WHERE c.disposition = 'claimed'), '[]'::jsonb))
     FROM public.fn_notifying_claim(v_w, v_run, '${F.orgA}', 10) c));`,
        val("old_pending", `SELECT count(*) FROM public.notifying_deliveries WHERE org_id = '${F.orgA}' AND status = 'pending' AND created_at < now() - interval '2 hours'`),
      ].join("\n"),
    );
    expect(r.claim).toEqual({ dropped: 500, claimed: ["22"] });
    expect(r.old_pending).toBe(1);
  });

  it("fails a delivery whose 8 attempts are used up when its last claim's lease ran out", () => {
    const r = ownerReport<Record<string, unknown>>(
      [sub(1, managerA.userId), notice(10), delivery(21, 10, 1, { attempts: 8 }), claim("claim"), state("after", 21)].join("\n"),
    );
    expect(r.claim).toMatchObject([{ disposition: "failed", delivery: "21", code: "attempts_exhausted", attempt: 8, address: null }]);
    expect(r.after).toMatchObject({ status: "failed", code: "attempts_exhausted", attempts: 8, settled: true });
  });

  it("refuses bad arguments, and any run that is not the worker's live lease", () => {
    const r = ownerReport<Record<string, StepResult>>(
      [
        step("no_org", `PERFORM public.fn_notifying_claim(v_w, v_run, NULL, 5)`),
        step("limit_0", `PERFORM public.fn_notifying_claim(v_w, v_run, '${F.orgA}', 0)`),
        step("limit_51", `PERFORM public.fn_notifying_claim(v_w, v_run, '${F.orgA}', 51)`),
        step("other_run", `PERFORM public.fn_notifying_claim(v_w, gen_random_uuid(), '${F.orgA}', 5)`),
        step("other_worker", `PERFORM public.fn_notifying_claim(gen_random_uuid(), v_run, '${F.orgA}', 5)`),
        step("due_other_run", `PERFORM public.fn_notifying_due(v_w, gen_random_uuid())`),
        step("prune_other_run", `PERFORM public.fn_notifying_prune(v_w, gen_random_uuid())`),
        "  PERFORM public.fn_worker_lease_settle(v_run, 'succeeded');",
        step("settled_run", `PERFORM public.fn_notifying_claim(v_w, v_run, '${F.orgA}', 5)`),
      ].join("\n"),
    );
    const args = { ok: false, sqlstate: "22023", detail: "notifying_claim_arguments" };
    expect(r.no_org).toMatchObject(args);
    expect(r.limit_0).toMatchObject(args);
    expect(r.limit_51).toMatchObject(args);
    const notLive = { ok: false, sqlstate: "55000", detail: "worker_lease_not_live" };
    for (const name of ["other_run", "other_worker", "due_other_run", "prune_other_run", "settled_run"]) {
      expect(r[name], name).toMatchObject(notLive);
    }
  });

  // ── fn_notifying_settle ────────────────────────────────────────────────

  it("settles sent, failed and dropped, and backs a retry off 2, 4, 8, 16, 32, 60 and 60 minutes before failing it for good at the 8th attempt", () => {
    const retries = Array.from({ length: 8 }, (_, i) =>
      [claim(`c${i + 1}`), val(`s${i + 1}`, settle("retry", 21, "email_unreachable")), state(`d${i + 1}`, 21), dueNow(21)].join("\n"),
    );
    const r = ownerReport<Record<string, unknown>>(
      [
        sub(1, managerA.userId),
        notice(10),
        notice(11, { source: F.source2 }),
        notice(12, { source: "a4690000-0000-4000-8009-000000000003" }),
        notice(13, { source: "a4690000-0000-4000-8009-000000000004" }),
        delivery(21, 10, 1),
        delivery(22, 11, 1),
        delivery(23, 12, 1),
        delivery(24, 13, 1),
        claim("first"),
        val("sent", settle("sent", 22)),
        state("sent_state", 22),
        val("failed", settle("failed", 23, "notice_invalid")),
        state("failed_state", 23),
        val("dropped", settle("dropped", 24, "channel_unavailable")),
        state("dropped_state", 24),
        `  PERFORM ${settle("retry", 21, "email_unreachable")};`,
        dueNow(21),
        ...retries.slice(1),
      ].join("\n"),
    );
    expect(r.sent).toBe("sent");
    expect(r.sent_state).toMatchObject({ status: "sent", code: null, leased: false, settled: true });
    expect(r.failed).toBe("failed");
    expect(r.failed_state).toMatchObject({ status: "failed", code: "notice_invalid", leased: false, settled: true });
    expect(r.dropped).toBe("dropped");
    expect(r.dropped_state).toMatchObject({ status: "dropped", code: "channel_unavailable", settled: true });
    const minutes = [4, 8, 16, 32, 60, 60];
    for (let attempt = 2; attempt <= 7; attempt++) {
      expect(r[`s${attempt}`], `attempt ${attempt}`).toBe("pending");
      expect(r[`d${attempt}`], `attempt ${attempt}`).toMatchObject({
        status: "pending",
        attempts: attempt,
        code: "email_unreachable",
        leased: false,
        retry_minutes: minutes[attempt - 2],
      });
    }
    expect(r.s8).toBe("failed");
    expect(r.d8).toMatchObject({ status: "failed", attempts: 8, code: "email_unreachable", settled: true, leased: false });
  });

  it("waits 2 minutes after a first failed attempt", () => {
    const r = ownerReport<Record<string, unknown>>(
      [sub(1, managerA.userId), notice(10), delivery(21, 10, 1), claim("c"), val("s", settle("retry", 21, "email_rejected")), state("d", 21)].join("\n"),
    );
    expect(r.s).toBe("pending");
    expect(r.d).toMatchObject({ attempts: 1, retry_minutes: 2, code: "email_rejected" });
  });

  it("refuses, in order: bad arguments, a run that is not the live lease, an unknown delivery, a settled one, one never claimed", () => {
    const r = ownerReport<Record<string, StepResult>>(
      [
        sub(1, managerA.userId),
        notice(10),
        notice(11, { source: F.source2 }),
        delivery(21, 10, 1),
        delivery(22, 11, 1, { due: "-10 minutes" }),
        claim("c"),
        step("bad_outcome", `PERFORM ${settle("lost", 21, "x")}`),
        step("sent_with_code", `PERFORM ${settle("sent", 21, "email_rejected")}`),
        step("retry_without_code", `PERFORM ${settle("retry", 21)}`),
        step("bad_code", `PERFORM ${settle("failed", 21, "Bad Code")}`),
        step("bad_args_before_lease", `PERFORM public.fn_notifying_settle(v_w, gen_random_uuid(), '${id(21)}', 'lost', NULL)`),
        step("not_live", `PERFORM public.fn_notifying_settle(v_w, gen_random_uuid(), '${id(21)}', 'sent', NULL)`),
        step("unknown", `PERFORM public.fn_notifying_settle(v_w, v_run, gen_random_uuid(), 'sent', NULL)`),
        step("not_claimed", `PERFORM ${settle("sent", 22)}`),
        `  PERFORM ${settle("sent", 21)};`,
        step("settled", `PERFORM ${settle("sent", 21)}`),
      ].join("\n"),
    );
    const args = { ok: false, sqlstate: "22023", detail: "notifying_settle_arguments" };
    for (const name of ["bad_outcome", "sent_with_code", "retry_without_code", "bad_code", "bad_args_before_lease"]) {
      expect(r[name], name).toMatchObject(args);
    }
    expect(r.not_live).toMatchObject({ ok: false, sqlstate: "55000", detail: "worker_lease_not_live" });
    expect(r.unknown).toMatchObject({ ok: false, sqlstate: "P0002", detail: "notifying_delivery_not_found" });
    expect(r.not_claimed).toMatchObject({ ok: false, sqlstate: "55000", detail: "notifying_delivery_not_claimed" });
    expect(r.settled).toMatchObject({ ok: false, sqlstate: "55000", detail: "notifying_delivery_settled" });
  });

  // ── fn_notifying_due ───────────────────────────────────────────────────

  it("lists the organizations with claimable deliveries where Notifying is on, oldest first, and marks one due for over ten minutes as overdue", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        sub(1, managerA.userId),
        sub(2, managerA.userId, F.orgC),
        sub(3, managerB.userId, F.orgB),
        notice(10, { age: "5 minutes" }),
        notice(11, { event: "resolved", age: "4 minutes" }),
        notice(12, { org: F.orgC, age: "20 minutes" }),
        notice(13, { org: F.orgB, age: "1 hour" }),
        notice(14, { source: F.source2, age: "1 minute" }),
        delivery(21, 10, 1, { age: "5 minutes" }),
        // Held back by 21: not counted.
        delivery(22, 11, 1, { age: "4 minutes" }),
        delivery(23, 12, 2, { org: F.orgC, age: "20 minutes", due: "12 minutes" }),
        // Notifying off for B: left out, however old.
        delivery(24, 13, 3, { org: F.orgB, age: "1 hour" }),
        // Not yet due.
        delivery(25, 14, 1, { due: "-5 minutes" }),
        val(
          "due",
          `(SELECT jsonb_agg(jsonb_build_object('org', d.org_id, 'due', d.due, 'overdue', d.overdue, 'failing', d.failing,
              'minutes', round(EXTRACT(EPOCH FROM now() - d.oldest_due_at) / 60)))
              FROM public.fn_notifying_due(v_w, v_run) d WHERE d.org_id IN ('${F.orgA}', '${F.orgB}', '${F.orgC}'))`,
        ),
      ].join("\n"),
    );
    expect(r.due).toEqual([
      { org: F.orgC, due: 1, overdue: true, failing: false, minutes: 12 },
      { org: F.orgA, due: 1, overdue: false, failing: false, minutes: 5 },
    ]);
  });

  it("lists an organization whose only deliveries wait in their backoff after failing as failing, with nothing due, and only while nothing was sent there lately", () => {
    // One pending delivery whose last attempt failed, created 20 minutes ago and due in 5.
    const failed = (extra: string[] = [], org = F.orgA, age = "20 minutes") => [
      sub(1, managerA.userId, org),
      sub(2, managerB.userId, org),
      notice(10, { org, age }),
      delivery(21, 10, 1, { org, age, due: "-5 minutes", attempts: 2, error: "email_unreachable" }),
      ...extra,
      val(
        "due",
        `(SELECT jsonb_agg(jsonb_build_object('org', d.org_id, 'due', d.due, 'oldest', d.oldest_due_at IS NULL, 'overdue', d.overdue,
            'failing', d.failing)) FROM public.fn_notifying_due(v_w, v_run) d WHERE d.org_id = '${org}')`,
      ),
    ];
    const rows = (lines: string[]) => ownerReport<Record<string, unknown>>(lines.join("\n")).due;
    // Failing, nothing claimable (so not overdue either).
    expect(rows(failed())).toEqual([{ org: F.orgA, due: 0, oldest: true, overdue: false, failing: true }]);
    // Younger than ten minutes: not failing yet, and not listed.
    expect(rows(failed([], F.orgA, "9 minutes"))).toBeNull();
    // Something of the organization was sent in the last ten minutes: not failing.
    expect(rows(failed([notice(11, { source: F.source2, age: "6 minutes" }), delivery(22, 11, 2, { age: "6 minutes", status: "sent", settled: true })]))).toBeNull();
    // Sent 13 minutes ago: failing again.
    expect(
      rows(failed([notice(11, { source: F.source2, age: "14 minutes" }), delivery(22, 11, 2, { age: "14 minutes", status: "sent", settled: true })])),
    ).toEqual([{ org: F.orgA, due: 0, oldest: true, overdue: false, failing: true }]);
    // Notifying off for the organization: left out.
    expect(rows(failed([], F.orgB))).toBeNull();
    // Claimable and failing both: one row with the count.
    expect(
      rows(
        failed([notice(12, { source: "a4690000-0000-4000-8009-000000000003", age: "2 minutes" }), delivery(23, 12, 2, { age: "2 minutes" })]),
      ),
    ).toEqual([{ org: F.orgA, due: 1, oldest: false, overdue: false, failing: true }]);
  });

  it("calls a delivery stuck only once it is claimable and has been due for more than ten minutes, alike for fn_notifying_due's overdue and fn_notifying_health's oldest_pending_at", () => {
    // One case per block, since both answers are per organization or topic.
    // The block is one transaction, so now() is fixed and ten minutes exactly is ten minutes.
    const stuck = (lines: string[]) =>
      ownerReport<{ overdue: boolean; oldest: string | null; created: string | null; pending: number }>(
        [
          sub(1, managerA.userId),
          ...lines,
          val("overdue", `COALESCE((SELECT bool_or(d.overdue) FROM public.fn_notifying_due(v_w, v_run) d WHERE d.org_id = '${F.orgA}'), false)`),
          val("created", `(SELECT min(created_at) FROM public.notifying_deliveries WHERE org_id = '${F.orgA}' AND id = '${id(21)}')`),
          // Health, read as the manager of A, as the watcher reads it.
          `  PERFORM set_config('request.jwt.claims', '${JSON.stringify({ sub: managerA.userId, role: "authenticated" })}', true);`,
          "  SET LOCAL ROLE authenticated;",
          val("oldest", `(SELECT h.oldest_pending_at FROM public.fn_notifying_health('${F.orgA}') h WHERE h.topic = '${TOPIC}')`),
          val("pending", `(SELECT h.pending FROM public.fn_notifying_health('${F.orgA}') h WHERE h.topic = '${TOPIC}')`),
          "  RESET ROLE;",
        ].join("\n"),
      );
    const behind = (r: { overdue: boolean; oldest: string | null; created: string | null }) => {
      // The two agree, and health names the stuck delivery's creation.
      expect(r.oldest === null, "health and fn_notifying_due agree").toBe(!r.overdue);
      if (r.oldest !== null) expect(Date.parse(r.oldest)).toBe(Date.parse(r.created!));
      return r.overdue;
    };

    // Waiting out its backoff after two failed attempts: created two hours ago, due in five minutes.
    const backoff = stuck([notice(10, { age: "2 hours" }), delivery(21, 10, 1, { age: "2 hours", due: "-5 minutes", attempts: 2, error: "email_unreachable" })]);
    expect(behind(backoff)).toBe(false);
    expect(backoff.pending).toBe(1);
    // Due for eleven minutes: stuck.
    expect(behind(stuck([notice(10, { age: "2 hours" }), delivery(21, 10, 1, { age: "2 hours", due: "11 minutes", attempts: 2, error: "email_unreachable" })]))).toBe(true);
    // Due ten minutes ago exactly: not yet.
    expect(behind(stuck([notice(10, { age: "2 hours" }), delivery(21, 10, 1, { age: "2 hours", due: "10 minutes" })]))).toBe(false);
    // Ten minutes and a second: stuck.
    expect(behind(stuck([notice(10, { age: "2 hours" }), delivery(21, 10, 1, { age: "2 hours", due: "10 minutes 1 second" })]))).toBe(true);
    // Due for an hour but held back behind the same subscriber's earlier notice about the source, itself in its backoff: not stuck.
    expect(
      behind(
        stuck([
          notice(9, { age: "3 hours" }),
          delivery(20, 9, 1, { age: "3 hours", due: "-5 minutes", attempts: 3, error: "email_unreachable" }),
          notice(10, { event: "resolved", age: "1 hour" }),
          delivery(21, 10, 1, { age: "1 hour" }),
        ]),
      ),
    ).toBe(false);
    // Due for an hour and being sent under a live delivery lease: not stuck.
    expect(behind(stuck([notice(10, { age: "1 hour" }), delivery(21, 10, 1, { age: "1 hour", lease: "1 minute" })]))).toBe(false);
    // Due for an hour under a lease that has run out: stuck again.
    expect(behind(stuck([notice(10, { age: "1 hour" }), delivery(21, 10, 1, { age: "1 hour", lease: "-1 minute" })]))).toBe(true);
  });

  // ── fn_notifying_prune ─────────────────────────────────────────────────

  it("deletes settled notices older than 400 days with their deliveries, an organization's with Notifying off included, and keeps the rest", () => {
    const r = ownerReport<Record<string, unknown>>(
      [
        sub(1, managerA.userId),
        sub(2, managerB.userId, F.orgB),
        // Old and settled, in A (on) and in B (off): both deleted.
        notice(10, { age: "401 days" }),
        delivery(21, 10, 1, { age: "401 days", status: "sent", settled: true }),
        notice(11, { org: F.orgB, age: "500 days" }),
        delivery(22, 11, 2, { org: F.orgB, age: "500 days", status: "failed", settled: true }),
        // Old with a pending delivery: kept.
        notice(12, { age: "401 days", source: F.source2 }),
        delivery(23, 12, 1, { age: "401 days", due: "-1 day" }),
        // Young: kept.
        notice(13, { age: "399 days", source: "a4690000-0000-4000-8009-000000000003" }),
        delivery(24, 13, 1, { age: "399 days", status: "dropped", settled: true }),
        val("pruned", `(SELECT to_jsonb(p) FROM public.fn_notifying_prune(v_w, v_run) p)`),
        val(
          "notices",
          `(SELECT jsonb_agg(right(n.id::text, 2) ORDER BY n.id) FROM public.notifying_notices n WHERE n.id IN ('${id(10)}', '${id(11)}', '${id(12)}', '${id(13)}'))`,
        ),
        val(
          "deliveries",
          `(SELECT jsonb_agg(right(d.id::text, 2) ORDER BY d.id) FROM public.notifying_deliveries d WHERE d.id IN ('${id(21)}', '${id(22)}', '${id(23)}', '${id(24)}'))`,
        ),
      ].join("\n"),
    );
    expect(r.pruned).toMatchObject({ notices_deleted: 2 });
    expect(r.notices).toEqual(["12", "13"]);
    expect(r.deliveries).toEqual(["23", "24"]);
  });

  it("drops pending deliveries where Notifying has been off 7 days, and keeps those where it is on, off less long, or under a live lease", () => {
    const orgD = "a4690000-0000-4000-8000-00000000000d";
    const r = ownerReport<Record<string, unknown>>(
      [
        `  INSERT INTO public.organizations (id, name) VALUES ('${orgD}', 'Deliver Org D');`,
        `  INSERT INTO public.mgm_plugins (org_id, plugin_name, version, enabled) VALUES ('${orgD}', 'notifying', '0.1.0', false);`,
        // A was off 10 days ago, but is on now.
        audit(F.orgA, "true", false, "10 days"),
        audit(F.orgA, "false", true, "9 days"),
        // B (no state row) has been off for ever; D was turned off 3 days ago.
        audit(orgD, "true", false, "3 days"),
        sub(1, managerA.userId),
        sub(2, managerB.userId, F.orgB),
        sub(3, superAdmin.userId, orgD),
        notice(10, { age: "8 days" }),
        notice(11, { org: F.orgB, age: "8 days" }),
        notice(12, { org: F.orgB, age: "8 days", source: F.source2 }),
        notice(13, { org: orgD, age: "8 days" }),
        delivery(21, 10, 1, { age: "8 days", due: "-1 minute" }),
        delivery(22, 11, 2, { org: F.orgB, age: "8 days" }),
        delivery(23, 12, 2, { org: F.orgB, age: "8 days", lease: "1 minute" }),
        delivery(24, 13, 3, { org: orgD, age: "8 days" }),
        val("pruned", `(SELECT to_jsonb(p) FROM public.fn_notifying_prune(v_w, v_run) p)`),
        state("on", 21),
        state("off_long", 22),
        state("leased", 23),
        state("off_short", 24),
      ].join("\n"),
    );
    expect(r.pruned).toMatchObject({ deliveries_dropped: 1 });
    expect(r.on).toMatchObject({ status: "pending" });
    expect(r.off_long).toMatchObject({ status: "dropped", code: "notifying_off", settled: true });
    expect(r.leased).toMatchObject({ status: "pending", leased: true });
    expect(r.off_short).toMatchObject({ status: "pending" });
  });

  it("left nothing behind: no open run of the worker and no fixture notice", () => {
    expect(
      ownerRows<{ open: number; notices: number }>(
        `SELECT (SELECT count(*)::int FROM public.mgm_worker_runs r JOIN public.mgm_workers w ON w.id = r.worker_id
                  WHERE w.job = '${JOB}' AND r.outcome IS NULL) AS open,
                (SELECT count(*)::int FROM public.notifying_notices WHERE topic = '${TOPIC}') AS notices`,
      ),
    ).toEqual([{ open: 0, notices: 0 }]);
  });
});
