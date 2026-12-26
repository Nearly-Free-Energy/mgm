/**
 * site_checks.test.ts (migrations 20261221100000 and 20261221110000, RFC
 * #525, ADR-013)
 *
 * Verifies, against a live local Supabase through PostgREST, the site checks
 * plugin's records:
 *   - the seven tables' columns, privileges and policies: staff of the
 *     organization read them; no API role writes any of them; a tenant
 *     and anon read nothing. An agent token (mgm_agent) holds column grants
 *     and twin policies on six of them (20261221120000), which
 *     agent_role.test.ts pins and site-checks.db.test.ts reads;
 *     table-level, it holds nothing, and nothing of check_result_changes;
 *   - the five write functions are granted to `authenticated` alone, and
 *     each checks the caller, the organization and then the plugin, in that
 *     order, before anything else;
 *   - fn_site_checks_import stores a version with its lines in order,
 *     refuses a reference used twice and a version that exists;
 *   - fn_site_checks_start_run freezes the version and opens one result per
 *     line, refusing another organization's version;
 *   - fn_site_checks_record writes one change row per real change, none for
 *     the same result sent again, refuses a reading on a line without a
 *     unit, and refuses any change once the run is submitted;
 *   - fn_site_checks_submit_run refuses while a line is open and answers the
 *     submitted run again on a second call;
 *   - fn_site_checks_run_counts counts by status in the database, for the
 *     caller's own runs only, and the run's changes are read past the
 *     database API's 1000-row limit (review of #527, must-fix 1);
 *   - the site-check-photos bucket is private, an upload is kept to the
 *     caller's organization's folder, fn_site_checks_add_photo records only
 *     an object that is stored at its result's path, and staff of another
 *     organization can neither read nor link it.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assertEnvironmentReady,
  shouldSkip,
  serviceClient,
  cleanupTestData,
  createTestUser,
  clientAs,
  mintAgentJwt,
  runAsDatabaseOwner,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";
import { SITE_CHECKS_PLUGIN_NAME, SITE_CHECKS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { listRuns, PAGE_ROWS, runChanges } from "@/lib/site-checks/read";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[site_checks] SKIP_RLS_TESTS=1 — skipping suite.");
}

const id = (group: number, n: number) => `e5250000-0000-4000-81${String(group).padStart(2, "0")}-${String(n).padStart(12, "0")}`;

const F = {
  org: id(0, 1),
  // Staff of their own, Site checks on: must see nothing of F.org.
  otherOrg: id(0, 2),
  // The plugin is off (no row).
  orgOff: id(0, 3),
  comm: id(1, 1),
  mg: id(2, 1),
  otherComm: id(1, 2),
  otherMg: id(2, 2),
  tenant: id(5, 1),
  photo: id(9, 1),
};

const EMAIL = {
  manager: `sc-mgr-${Date.now()}@test.local`,
  otherManager: `sc-other-${Date.now()}@test.local`,
  offManager: `sc-off-${Date.now()}@test.local`,
  tenant: `sc-tenant-${Date.now()}@test.local`,
};

const TABLES = ["check_lines", "check_list_versions", "check_lists", "check_photos", "check_result_changes", "check_results", "check_runs"];

const CHECKLIST = {
  name: "Machine checks",
  version: "1",
  lines: [
    { ref: "1.01", section: "Tests", title: "Supply voltage", what: "Measure.", look_for: "In range.", reading: { unit: "V", min: 376, max: 424 } },
    { ref: "1.02", section: "Tests", title: "Earth present", what: "Look.", look_for: "Present." },
  ],
};

let manager: TestUser;
let otherManager: TestUser;
let offManager: TestUser;
let tenantUser: TestUser;
let svc: SupabaseClient;
let versionId: string;
let runId: string;
let results: { id: string; ref: string }[];

type RpcError = { code?: string; message?: string; details?: string } | null;

function expectRefused(error: RpcError, code: string, detail: string) {
  expect(error?.details, JSON.stringify(error)).toBe(detail);
  expect(error?.code).toBe(code);
}

function expectDenied(error: RpcError) {
  expect(
    error?.code === "42501" || error?.code === "PGRST202" || error?.message?.toLowerCase().includes("permission denied"),
    JSON.stringify(error),
  ).toBe(true);
}

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(result.output);
  const parsed = JSON.parse(result.stdout) as T[] | { rows?: T[] };
  return Array.isArray(parsed) ? parsed : (parsed.rows ?? []);
}

const importAs = (client: SupabaseClient, orgId: string, checklist: unknown = CHECKLIST) =>
  client.rpc("fn_site_checks_import", { _org_id: orgId, _checklist: checklist });
const startAs = (client: SupabaseClient, microgridId: string, version: string, title: string | null = null) =>
  client.rpc("fn_site_checks_start_run", { _microgrid_id: microgridId, _version_id: version, _title: title });
const recordAs = (client: SupabaseClient, resultId: string, status: string, reading: number | null = null, comment: string | null = null) =>
  client.rpc("fn_site_checks_record", { _result_id: resultId, _status: status, _reading: reading, _comment: comment });
const submitAs = (client: SupabaseClient, run: string) => client.rpc("fn_site_checks_submit_run", { _run_id: run });

const resultOf = (ref: string) => results.find((r) => r.ref === ref)!.id;
const photoPath = (resultId: string, photo = F.photo) => `${F.org}/${runId}/${resultId}/${photo}.jpg`;
// A JPEG's first bytes; the bucket checks the declared type, not the content.
const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0])], { type: "image/jpeg" });

async function turnOn(orgId: string): Promise<void> {
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: orgId, plugin_name: SITE_CHECKS_PLUGIN_NAME, version: SITE_CHECKS_PLUGIN_VERSION, enabled: true }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[site_checks] plugin: ${error.message}`);
}

async function removePhotos(): Promise<void> {
  for (const org of [F.org, F.otherOrg]) {
    const objects = ownerRows<{ name: string }>(
      `SELECT name FROM storage.objects WHERE bucket_id = 'site-check-photos' AND name LIKE '${org}/%'`,
    );
    if (objects.length > 0) await svc.storage.from("site-check-photos").remove(objects.map((o) => o.name));
  }
}

async function cleanupFixtures(): Promise<void> {
  await removePhotos();
  await cleanupTestData({ orgIds: [F.org, F.otherOrg, F.orgOff], userEmails: Object.values(EMAIL) });
}

// Every ownerRows() call starts the Supabase CLI, about 1.5 s on a CI runner, so
// a test that asks three questions passes the default limit of 5 s on a slow one.
desc("20261221100000_site_checks_records.sql and 20261221110000_site_checks_photos.sql", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    svc = await serviceClient();
    await cleanupFixtures();
    for (const [orgId, name] of [
      [F.org, "Site Checks Org"],
      [F.otherOrg, "Site Checks Other Org"],
      [F.orgOff, "Site Checks Off Org"],
    ]) {
      const { error } = await svc.from("organizations").insert({ id: orgId, name });
      if (error) throw new Error(error.message);
    }
    const rows: [string, Record<string, unknown>][] = [
      ["communities", { id: F.comm, org_id: F.org, name: "Site Checks Comm" }],
      ["microgrids", { id: F.mg, community_id: F.comm, name: "Site Checks MG" }],
      ["communities", { id: F.otherComm, org_id: F.otherOrg, name: "Site Checks Other Comm" }],
      ["microgrids", { id: F.otherMg, community_id: F.otherComm, name: "Site Checks Other MG" }],
      ["tenants", { id: F.tenant, microgrid_id: F.mg, display_name: "Site Checks Tenant", primary_phone: "+256700000925" }],
    ];
    for (const [table, row] of rows) {
      const { error } = await svc.from(table).insert(row);
      if (error) throw new Error(`[site_checks] ${table}: ${error.message}`);
    }
    await turnOn(F.org);
    await turnOn(F.otherOrg);
    manager = await createTestUser({ email: EMAIL.manager, role: "org_manager", scopeId: F.org });
    otherManager = await createTestUser({ email: EMAIL.otherManager, role: "org_manager", scopeId: F.otherOrg });
    offManager = await createTestUser({ email: EMAIL.offManager, role: "org_manager", scopeId: F.orgOff });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeType: "tenant", scopeId: F.tenant });
  }, 90_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  // ── The tables ─────────────────────────────────────────────────────────────

  it("pins the check_ tables and their columns", () => {
    const rows = ownerRows<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name LIKE 'check\\_%' ORDER BY table_name, column_name`,
    );
    const actual: Record<string, string[]> = {};
    for (const r of rows) (actual[r.table_name] ??= []).push(r.column_name);
    expect(actual).toEqual({
      check_lines: ["id", "look_for", "org_id", "position", "reading_max", "reading_min", "reading_unit", "ref", "section", "title", "version_id", "what"],
      check_list_versions: ["check_list_id", "frozen_at", "id", "imported_at", "imported_by", "line_count", "org_id", "version"],
      check_lists: ["created_at", "created_by", "id", "name", "org_id"],
      check_photos: ["added_at", "added_by", "bytes", "content_type", "height", "id", "org_id", "result_id", "storage_path", "taken_at", "width"],
      check_result_changes: [
        "changed_at", "changed_by", "id", "new_comment", "new_reading_value", "new_status", "old_comment", "old_reading_value",
        "old_status", "org_id", "result_id", "revision",
      ],
      check_results: ["comment", "id", "line_id", "org_id", "reading_unit", "reading_value", "recorded_at", "recorded_by", "revision", "run_id", "status"],
      check_runs: ["id", "microgrid_id", "org_id", "started_at", "started_by", "status", "submitted_at", "submitted_by", "title", "version_id"],
    });
  });

  it("grants only SELECT, to authenticated and the service role, and has one staff read policy on each table, with mgm_agent's twin and RESTRICTIVE policy on six", () => {
    const grants = ownerRows<{ table_name: string; grantee: string; privileges: string }>(
      `SELECT c.relname AS table_name, r.rolname AS grantee,
              string_agg(p.privilege, ',' ORDER BY p.privilege) AS privileges
         FROM pg_class c
         CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role'), ('mgm_agent')) AS r(rolname)
         CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) AS p(privilege)
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname LIKE 'check\\_%' AND c.relkind = 'r'
          AND has_table_privilege(r.rolname, c.oid, p.privilege)
        GROUP BY 1, 2 ORDER BY 1, 2`,
    );
    expect(grants).toEqual(
      TABLES.flatMap((table) => [
        { table_name: table, grantee: "authenticated", privileges: "SELECT" },
        { table_name: table, grantee: "service_role", privileges: "SELECT" },
      ]),
    );
    const rls = ownerRows<{ relname: string; relrowsecurity: boolean }>(
      `SELECT relname, relrowsecurity FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'check\\_%' AND relkind = 'r' ORDER BY 1`,
    );
    expect(rls).toEqual(TABLES.map((relname) => ({ relname, relrowsecurity: true })));
    const policies = ownerRows<{ tablename: string; cmd: string; roles: string; permissive: string }>(
      `SELECT tablename, cmd, array_to_string(roles, ',') AS roles, permissive FROM pg_policies
        WHERE schemaname = 'public' AND tablename LIKE 'check\\_%' ORDER BY 1, 3, 4`,
    );
    // check_result_changes holds old and new comments and who changed them,
    // so the assistant's role reads none of it (20261221120000).
    expect(policies).toEqual(
      TABLES.flatMap((tablename) => [
        { tablename, cmd: "SELECT", roles: "authenticated", permissive: "PERMISSIVE" },
        ...(tablename === "check_result_changes"
          ? []
          : [
              { tablename, cmd: "SELECT", roles: "mgm_agent", permissive: "PERMISSIVE" },
              { tablename, cmd: "SELECT", roles: "mgm_agent", permissive: "RESTRICTIVE" },
            ]),
      ]),
    );
  });

  it("grants the five write functions to authenticated alone, the counts to mgm_agent too, and the staff check to no API role", () => {
    const fns = [
      "fn_site_checks_import(uuid,jsonb)",
      "fn_site_checks_start_run(uuid,uuid,text)",
      "fn_site_checks_record(uuid,text,numeric,text,integer)",
      "fn_site_checks_submit_run(uuid)",
      "fn_site_checks_add_photo(uuid,uuid,text,text,integer,integer,integer,timestamptz)",
      "fn_site_checks_run_counts(uuid)",
      "fn_site_checks_require_staff(uuid)",
    ];
    const rows = ownerRows<Record<string, boolean | string>>(
      fns
        .map(
          (fn) =>
            `SELECT '${fn}' AS fn, ${["anon", "authenticated", "service_role", "mgm_agent"]
              .map((r) => `has_function_privilege('${r}', 'public.${fn}', 'EXECUTE') AS ${r}`)
              .join(", ")}`,
        )
        .join(" UNION ALL "),
    );
    for (const row of rows) {
      const isCheck = String(row.fn).startsWith("fn_site_checks_require_staff");
      // The runs view's counts, for an agent client too (20261221120000).
      const isCounts = String(row.fn).startsWith("fn_site_checks_run_counts");
      expect(row, String(row.fn)).toEqual({ fn: row.fn, anon: false, authenticated: !isCheck, service_role: false, mgm_agent: isCounts });
    }
    expect(rows).toHaveLength(fns.length);
  });

  // ── Importing and starting ─────────────────────────────────────────────────

  it("refuses anon, an agent token, a tenant, another organization's manager and a disabled plugin, in that order", async () => {
    expectDenied((await importAs(clientAs(testAnonKey()!), F.org)).error);
    expectDenied((await importAs(clientAs(await mintAgentJwt(manager.userId)), F.org)).error);
    expectRefused((await importAs(tenantUser.client, F.org)).error, "42501", "site_checks_forbidden");
    expectRefused((await importAs(otherManager.client, F.org)).error, "42501", "site_checks_forbidden");
    expectRefused((await importAs(offManager.client, F.orgOff)).error, "55000", "site_checks_disabled");
    // The staff check comes before the checklist is read.
    expectRefused((await importAs(offManager.client, F.orgOff, { nonsense: true })).error, "55000", "site_checks_disabled");
    const { count } = await svc.from("check_lists").select("id", { count: "exact", head: true }).in("org_id", [F.org, F.orgOff]);
    expect(count).toBe(0);
  });

  it("imports a version with its lines in order, and refuses a reference used twice and a version that exists", async () => {
    const imported = await importAs(manager.client, F.org);
    expect(imported.error).toBeNull();
    versionId = imported.data as string;
    const lines = await manager.client.from("check_lines").select("position, ref, reading_unit, reading_min, reading_max").eq("version_id", versionId).order("position");
    expect(lines.data).toEqual([
      { position: 1, ref: "1.01", reading_unit: "V", reading_min: 376, reading_max: 424 },
      { position: 2, ref: "1.02", reading_unit: null, reading_min: null, reading_max: null },
    ]);
    expectRefused((await importAs(manager.client, F.org)).error, "23505", "site_checks_version_exists");
    const twice = { ...CHECKLIST, version: "2", lines: [CHECKLIST.lines[0], CHECKLIST.lines[0]] };
    expectRefused((await importAs(manager.client, F.org, twice)).error, "22023", "site_checks_duplicate_ref");
  });

  it("starts a run that freezes the version and opens one result per line; another organization cannot use the version", async () => {
    expectRefused((await startAs(otherManager.client, F.otherMg, versionId)).error, "22023", "site_checks_version_not_found");
    const started = await startAs(manager.client, F.mg, versionId, " First visit ");
    expect(started.error).toBeNull();
    runId = started.data as string;
    const run = await manager.client.from("check_runs").select("title, status, microgrid_id").eq("id", runId).single();
    expect(run.data).toEqual({ title: "First visit", status: "in_progress", microgrid_id: F.mg });
    const version = await manager.client.from("check_list_versions").select("frozen_at").eq("id", versionId).single();
    expect(version.data?.frozen_at).not.toBeNull();
    const rows = await manager.client.from("check_results").select("id, status, revision, check_lines(ref)").eq("run_id", runId);
    results = (rows.data ?? []).map((r) => ({ id: r.id as string, ref: (r.check_lines as unknown as { ref: string }).ref }));
    expect((rows.data ?? []).map((r) => [r.status, r.revision])).toEqual([
      ["open", 0],
      ["open", 0],
    ]);
  });

  // ── Recording and submitting ───────────────────────────────────────────────

  it("records a line once per real change, keeps each change, and refuses a reading where the line takes none", async () => {
    const first = await recordAs(manager.client, resultOf("1.01"), "meets", 401.5, " At the isolator. ");
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({ status: "meets", reading_value: 401.5, reading_unit: "V", comment: "At the isolator.", revision: 1 });
    const again = await recordAs(manager.client, resultOf("1.01"), "meets", 401.5, "At the isolator.");
    expect(again.data).toMatchObject({ revision: 1 });
    const changed = await recordAs(manager.client, resultOf("1.01"), "fails", 430, null);
    expect(changed.data).toMatchObject({ status: "fails", revision: 2, comment: null });
    const changes = await manager.client
      .from("check_result_changes")
      .select("revision, old_status, new_status, old_reading_value, new_reading_value, changed_by")
      .eq("result_id", resultOf("1.01"))
      .order("revision");
    expect(changes.data).toEqual([
      { revision: 1, old_status: "open", new_status: "meets", old_reading_value: null, new_reading_value: 401.5, changed_by: manager.userId },
      { revision: 2, old_status: "meets", new_status: "fails", old_reading_value: 401.5, new_reading_value: 430, changed_by: manager.userId },
    ]);
    expectRefused((await recordAs(manager.client, resultOf("1.02"), "meets", 1)).error, "22023", "site_checks_no_reading");
    // JSON carries no NaN or infinity, but a direct call can send them as text.
    for (const reading of ["NaN", "Infinity", "-Infinity"]) {
      const odd = await manager.client.rpc("fn_site_checks_record", { _result_id: resultOf("1.01"), _status: "meets", _reading: reading as unknown as number });
      expectRefused(odd.error, "22023", "site_checks_invalid_reading");
    }
    // The revision the sender saw (ADR-013 decision 3): a change over a
    // newer revision is refused; the values the line already holds are not.
    const at = (revision: number, comment: string | null) =>
      manager.client.rpc("fn_site_checks_record", { _result_id: resultOf("1.01"), _status: "fails", _reading: 430, _comment: comment, _expected_revision: revision });
    expectRefused((await at(1, "Seen at revision 1.")).error, "55000", "site_checks_result_changed");
    expect((await at(1, null)).data).toMatchObject({ revision: 2, comment: null });
    const current = await at(2, "Retest booked.");
    expect(current.error).toBeNull();
    expect(current.data).toMatchObject({ revision: 3, comment: "Retest booked." });
    expectRefused((await recordAs(manager.client, resultOf("1.02"), "passed")).error, "22023", "site_checks_invalid_status");
    expectRefused((await recordAs(otherManager.client, resultOf("1.02"), "meets")).error, "42501", "site_checks_forbidden");
  });

  it("refuses to submit while a line is open, then submits once, and the run's lines can no longer change", async () => {
    expectRefused((await submitAs(manager.client, runId)).error, "55000", "site_checks_lines_open");
    expect((await recordAs(manager.client, resultOf("1.02"), "not_applicable")).error).toBeNull();
    const submitted = await submitAs(manager.client, runId);
    expect(submitted.error).toBeNull();
    expect(submitted.data).toMatchObject({ status: "submitted", submitted_by: manager.userId });
    const again = await submitAs(manager.client, runId);
    expect(again.data).toMatchObject({ status: "submitted", submitted_at: (submitted.data as { submitted_at: string }).submitted_at });
    expectRefused((await recordAs(manager.client, resultOf("1.02"), "meets")).error, "55000", "site_checks_run_closed");
  });

  it("counts each run's results by status in the database, for staff of the organization only", async () => {
    const counted = await manager.client.rpc("fn_site_checks_run_counts", { _microgrid_id: F.mg });
    expect(counted.error).toBeNull();
    expect(counted.data).toEqual([
      { run_id: runId, counts: { open: 0, meets: 0, fails: 1, clarify: 0, not_applicable: 1, monitoring: 0 } },
    ]);
    const runs = await listRuns(manager.client, F.mg);
    expect(runs.map((r) => [r.id, r.counts.fails, r.counts.not_applicable, r.counts.open])).toEqual([[runId, 1, 1, 0]]);
    for (const client of [otherManager.client, tenantUser.client]) {
      const { data } = await client.rpc("fn_site_checks_run_counts", { _microgrid_id: F.mg });
      expect(data ?? []).toEqual([]);
    }
  });

  it("reads every change of a run, past the database API's row limit", async () => {
    // Written as the owner: no API role writes changes, and 1,000 real
    // recordings would take minutes. Revisions after the two recorded above.
    const extra = PAGE_ROWS + 5;
    const seeded = runAsDatabaseOwner(
      `INSERT INTO public.check_result_changes (result_id, org_id, revision, old_status, new_status)
       SELECT '${resultOf("1.02")}', '${F.org}', 1 + g, 'not_applicable', 'not_applicable' FROM generate_series(1, ${extra}) AS g`,
    );
    expect(seeded.ok, seeded.output).toBe(true);
    const changes = await runChanges(manager.client, runId);
    // 1.01 has three changes; 1.02 its one recording and the seeded rows.
    expect(changes).toHaveLength(3 + 1 + extra);
    expect(new Set(changes.map((c) => `${c.result_id}:${c.revision}`)).size).toBe(changes.length);
    expect(await runChanges(otherManager.client, runId)).toEqual([]);
  });

  it("lets a tenant, anon and staff of another organization read none of it", async () => {
    for (const client of [tenantUser.client, otherManager.client, clientAs(testAnonKey()!)]) {
      for (const table of TABLES) {
        const { data } = await client.from(table).select("id").eq("org_id", F.org);
        expect(data ?? [], table).toEqual([]);
      }
    }
  });

  // ── Photos ─────────────────────────────────────────────────────────────────

  describe("photos", () => {
    let openRun: string;
    let openResult: string;

    beforeAll(async () => {
      if (skip) return;
      const started = await startAs(manager.client, F.mg, versionId, "Photos");
      if (started.error) throw new Error(started.error.message);
      openRun = started.data as string;
      const rows = await manager.client.from("check_results").select("id").eq("run_id", openRun).limit(1).single();
      openResult = rows.data!.id as string;
    });

    const path = (photo = F.photo) => `${F.org}/${openRun}/${openResult}/${photo}.jpg`;
    const add = (client: SupabaseClient, at: string, photo = F.photo) =>
      client.rpc("fn_site_checks_add_photo", {
        _result_id: openResult,
        _photo_id: photo,
        _storage_path: at,
        _content_type: "image/jpeg",
        _bytes: 11,
        _width: 1600,
        _height: 1200,
        _taken_at: null,
      });

    it("keeps the bucket private, to 3 MiB of JPEG, PNG or WebP", () => {
      const [bucket] = ownerRows<{ public: boolean; file_size_limit: number; allowed_mime_types: string[] }>(
        `SELECT public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = 'site-check-photos'`,
      );
      expect(bucket).toEqual({ public: false, file_size_limit: 3145728, allowed_mime_types: ["image/jpeg", "image/png", "image/webp"] });
    });

    it("refuses an upload to another organization's folder", async () => {
      const { error } = await otherManager.client.storage.from("site-check-photos").upload(path(id(9, 2)), jpeg(), { contentType: "image/jpeg" });
      expect(error).not.toBeNull();
    });

    it("records a photo only once it is stored at its result's path, and its organization alone reads and links it", async () => {
      expectRefused((await add(manager.client, path())).error, "22023", "site_checks_photo_missing");
      const uploaded = await manager.client.storage.from("site-check-photos").upload(path(), jpeg(), { contentType: "image/jpeg" });
      expect(uploaded.error).toBeNull();
      expectRefused((await add(manager.client, `${F.org}/elsewhere/${F.photo}.jpg`)).error, "22023", "site_checks_invalid_photo");
      const added = await add(manager.client, path());
      expect(added.error).toBeNull();
      expect(added.data).toMatchObject({ id: F.photo, storage_path: path(), bytes: 11, added_by: manager.userId });
      const linked = await manager.client.storage.from("site-check-photos").createSignedUrl(path(), 60);
      expect(linked.error).toBeNull();
      const stranger = await otherManager.client.storage.from("site-check-photos").createSignedUrl(path(), 60);
      expect(stranger.data).toBeNull();
      // Photos never reach a model (ADR-013 decision 7): an agent token, even
      // one minted for this organization's manager, can neither link nor read one.
      const agent = clientAs(await mintAgentJwt(manager.userId));
      expect((await agent.storage.from("site-check-photos").createSignedUrl(path(), 60)).data).toBeNull();
      expect((await agent.storage.from("site-check-photos").download(path())).data).toBeNull();
      const rows = await otherManager.client.from("check_photos").select("id").eq("org_id", F.org);
      expect(rows.data ?? []).toEqual([]);
      // A recorded photo stays: its uploader cannot remove the object under it.
      await manager.client.storage.from("site-check-photos").remove([path()]);
      const [still] = ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = 'site-check-photos' AND name = '${path()}'`);
      expect(still.n).toBe(1);
    });

    it("lets the uploader remove an object no photo row records, as the route does when recording fails", async () => {
      const loose = path(id(9, 3));
      expect((await manager.client.storage.from("site-check-photos").upload(loose, jpeg(), { contentType: "image/jpeg" })).error).toBeNull();
      await manager.client.storage.from("site-check-photos").remove([loose]);
      const [gone] = ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = 'site-check-photos' AND name = '${loose}'`);
      expect(gone.n).toBe(0);
    });

    it("refuses a photo id another result already uses", async () => {
      const rows = await manager.client.from("check_results").select("id").eq("run_id", openRun).neq("id", openResult).limit(1).single();
      const other = rows.data!.id as string;
      const at = `${F.org}/${openRun}/${other}/${F.photo}.jpg`;
      expect((await manager.client.storage.from("site-check-photos").upload(at, jpeg(), { contentType: "image/jpeg" })).error).toBeNull();
      const refused = await manager.client.rpc("fn_site_checks_add_photo", {
        _result_id: other,
        _photo_id: F.photo,
        _storage_path: at,
        _content_type: "image/jpeg",
        _bytes: 11,
        _width: null,
        _height: null,
        _taken_at: null,
      });
      expectRefused(refused.error, "22023", "site_checks_invalid_photo");
    });

    it("refuses an upload anywhere but a photo's place: another name, another run's folder, a submitted run", async () => {
      const bucket = manager.client.storage.from("site-check-photos");
      for (const at of [
        `${F.org}/loose.jpg`,
        `${F.org}/${openRun}/${openResult}/not-a-uuid.jpg`,
        `${F.org}/${openRun}/${openResult}/${id(9, 5)}.gif`,
        `${F.org}/${openRun}/${resultOf("1.02")}/${id(9, 5)}.jpg`,
        photoPath(resultOf("1.02"), id(9, 5)),
      ]) {
        expect((await bucket.upload(at, jpeg(), { contentType: "image/jpeg" })).error, at).not.toBeNull();
      }
    });

    it("records the stored object's own type and size, not the ones the caller names", async () => {
      const photo = id(9, 6);
      const bucket = manager.client.storage.from("site-check-photos");
      expect((await bucket.upload(path(photo), jpeg(), { contentType: "image/jpeg" })).error).toBeNull();
      const told = await manager.client.rpc("fn_site_checks_add_photo", {
        _result_id: openResult,
        _photo_id: photo,
        _storage_path: path(photo),
        _content_type: "image/jpeg",
        _bytes: 999,
        _width: null,
        _height: null,
        _taken_at: null,
      });
      expect(told.error).toBeNull();
      expect(told.data).toMatchObject({ bytes: 11, content_type: "image/jpeg" });
      // Stored as PNG under a .jpg name: refused. (A Blob's own type is the
      // one Storage keeps, so the body is a PNG-typed Blob.)
      const png = id(9, 7);
      const asPng = new Blob([await jpeg().arrayBuffer()], { type: "image/png" });
      expect((await bucket.upload(path(png), asPng, { contentType: "image/png" })).error).toBeNull();
      expectRefused((await add(manager.client, path(png), png)).error, "22023", "site_checks_invalid_photo");
    });

    it("refuses a photo on a submitted run", async () => {
      // The bucket refuses the upload itself (above); the function refuses the record.
      const at = photoPath(resultOf("1.02"), id(9, 4));
      const refused = await manager.client.rpc("fn_site_checks_add_photo", {
        _result_id: resultOf("1.02"),
        _photo_id: id(9, 4),
        _storage_path: at,
        _content_type: "image/jpeg",
        _bytes: 11,
        _width: null,
        _height: null,
        _taken_at: null,
      });
      expectRefused(refused.error, "55000", "site_checks_run_closed");
    });
  });
});
