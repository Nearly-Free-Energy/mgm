/**
 * rls.helpers.ts
 *
 * Shared utilities for the RLS test harness.
 *
 * Design:
 *   - JWTs are minted locally with `jose` + SUPABASE_JWT_SECRET — fast, offline, no GoTrue dependency.
 *   - Service-role client is used for all fixture setup (bypasses RLS).
 *   - `clientAs(jwt)` returns an anon-key client with a custom Authorization header,
 *     which is how Supabase RLS evaluates auth.uid() in impersonation tests.
 *
 * Required env vars (set in .env.local):
 *   SUPABASE_JWT_SECRET              — local Supabase JWT signing secret
 *   MGM_PUBLIC_SUPABASE_ANON_KEY     — local anon/publishable key (for non-service-role clients);
 *                                      CI exports it too (.github/workflows/test.yml)
 *
 * The LOCAL_SUPABASE_URL is always http://localhost:54321 — RLS tests never run against cloud.
 * A local service-role JWT is derived at runtime from SUPABASE_JWT_SECRET.
 *
 * Role strings use inline literals (not imported from src/lib/roles.ts) because ticket C
 * (#51) may not have shipped yet. When C lands, replace literals with imports.
 */

import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SignJWT } from "jose";
import { isPeriodKeptError } from "@/lib/billing/period-delete";

// ── Constants ─────────────────────────────────────────────────────────────

// RLS tests always target local Supabase — never cloud.
const configuredTestUrl = process.env.MGM_TEST_SUPABASE_URL ?? "http://localhost:54321";
const parsedTestUrl = new URL(configuredTestUrl);
if (!['localhost', '127.0.0.1', '[::1]'].includes(parsedTestUrl.hostname) || parsedTestUrl.protocol !== 'http:') {
  throw new Error("MGM_TEST_SUPABASE_URL must be an HTTP loopback service; cloud databases are forbidden in tests.");
}
export const LOCAL_SUPABASE_URL = configuredTestUrl;

// ── Environment guard ────────────────────────────────────────────────────

/**
 * The local anon/publishable key for tests: MGM_PUBLIC_SUPABASE_ANON_KEY,
 * which setup.sh writes to .env.local and CI exports (test.yml). The retired
 * NEXT_PUBLIC_SUPABASE_ANON_KEY is not read (#79).
 */
export function testAnonKey(): string | undefined {
  return process.env.MGM_PUBLIC_SUPABASE_ANON_KEY?.trim() || undefined;
}

export function shouldSkip(): boolean {
  return process.env.SKIP_RLS_TESTS === "1";
}

/**
 * Validates that the required environment variables are set and that the local
 * Supabase instance is reachable. Throws with an actionable message if not.
 *
 * Call once in beforeAll at the top of the test file.
 */
export async function assertEnvironmentReady(): Promise<void> {
  if (shouldSkip()) {
    return; // Explicit opt-out — skip cleanly without erroring.
  }

  const missing: string[] = [];
  if (!process.env.SUPABASE_JWT_SECRET) missing.push("SUPABASE_JWT_SECRET");
  if (!testAnonKey()) missing.push("MGM_PUBLIC_SUPABASE_ANON_KEY");

  if (missing.length > 0) {
    throw new Error(
      `[RLS tests] Missing required environment variables: ${missing.join(", ")}.\n` +
        "These tests require a running local Supabase CLI instance.\n" +
        "Run ./setup.sh to set up your local environment.\n" +
        "Retrieve SUPABASE_JWT_SECRET with: supabase status -o env | grep '^JWT_SECRET='\n" +
        "Set SKIP_RLS_TESTS=1 to bypass this check (CI without local Supabase)."
    );
  }

  // Verify the local Supabase is actually reachable at the Kong port (54321).
  // Reject cloud URLs — RLS tests must not pollute shared dev DBs.
  try {
    const res = await fetch(`${LOCAL_SUPABASE_URL}/rest/v1/`, {
      headers: {
        apikey: testAnonKey() ?? "",
      },
      signal: AbortSignal.timeout(3000),
    });
    // PostgREST returns 200 or 401 for the root — either confirms reachability.
    if (res.status >= 500) {
      throw new Error(`Unexpected HTTP ${res.status}`);
    }
  } catch (err) {
    throw new Error(
      `[RLS tests] Cannot reach local Supabase at ${LOCAL_SUPABASE_URL}.\n` +
        "Start it with: MGM_ALLOW_DEV_CREDENTIAL_KEY=1 supabase start (or ./setup.sh)\n" +
        "Or set SKIP_RLS_TESTS=1 to bypass.\n" +
        `Original error: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

// ── JWT minting ───────────────────────────────────────────────────────────

function jwtSecretBytes(): Uint8Array {
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) throw new Error("[RLS tests] SUPABASE_JWT_SECRET is not set");
  return new TextEncoder().encode(secret);
}

/**
 * Mints a JWT for an end-user (role='authenticated').
 * Used to impersonate a specific auth.users row in RLS evaluation.
 * Supabase derives auth.uid() from the 'sub' claim.
 */
export async function mintUserJwt(userId: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    sub: userId,
    aud: "authenticated",
    role: "authenticated",
    iss: `${LOCAL_SUPABASE_URL}/auth/v1`,
    iat: now,
    exp: now + 3600,
  })
    .setProtectedHeader({ alg: "HS256" })
    .sign(jwtSecretBytes());
}

/**
 * Mints a JWT for an agent client's token: the person `userId`, under the
 * role the access-token hook gives an agent client, `mgm_agent`
 * (20261126160000, #274), with the `client_id` and kind claims the hook's
 * token carries (Supabase Auth writes `client_id`, the hook
 * `mgm_client_kind`; 20261126160100). PostgREST switches to that role, so a
 * client bound to this JWT reads only what migrations grant `mgm_agent`. A
 * test that loads a marked view with an agent token mints it here. The
 * client need not exist in `mgm_clients`: nothing on the database side reads
 * `client_id` from a token today. If something does, pass the id of a
 * client the test lists.
 */
export const TEST_AGENT_CLIENT_ID = "00000000-0000-4000-8000-000000000274";

export async function mintAgentJwt(
  userId: string,
  clientId: string = TEST_AGENT_CLIENT_ID
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    sub: userId,
    aud: "authenticated",
    role: "mgm_agent",
    client_id: clientId,
    mgm_client_kind: "agent",
    iss: `${LOCAL_SUPABASE_URL}/auth/v1`,
    iat: now,
    exp: now + 3600,
  })
    .setProtectedHeader({ alg: "HS256" })
    .sign(jwtSecretBytes());
}

/**
 * Mints a service-role JWT from the local JWT secret.
 * Used for fixture setup — bypasses all RLS policies — and as the
 * SUPABASE_SERVICE_ROLE_KEY a test stubs when the code under test builds
 * its own service-role client.
 */
export async function mintServiceRoleJwt(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    role: "service_role",
    iss: "supabase-demo",
    iat: now,
    exp: now + 3600,
  })
    .setProtectedHeader({ alg: "HS256" })
    .sign(jwtSecretBytes());
}

// ── Supabase client factories ─────────────────────────────────────────────

/**
 * Service-role client — bypasses RLS. Used in beforeAll/afterAll for fixture setup.
 * The service-role JWT is derived at runtime from SUPABASE_JWT_SECRET.
 */
export async function serviceClient(): Promise<SupabaseClient> {
  const serviceRoleJwt = await mintServiceRoleJwt();
  return createClient(LOCAL_SUPABASE_URL, serviceRoleJwt, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Returns a Supabase client that uses the given user JWT as the Authorization bearer.
 * The anon key is required by PostgREST as the apikey header; the JWT overrides
 * the role for RLS evaluation (auth.uid() = sub claim from JWT).
 */
export function clientAs(jwt: string): SupabaseClient {
  const anonKey = testAnonKey();
  if (!anonKey) {
    throw new Error("[RLS tests] MGM_PUBLIC_SUPABASE_ANON_KEY is not set");
  }
  return createClient(LOCAL_SUPABASE_URL, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        Authorization: `Bearer ${jwt}`,
      },
    },
  });
}

// ── Test user / fixture creation ──────────────────────────────────────────

export interface TestUser {
  userId: string;
  jwt: string;
  client: SupabaseClient;
}

/**
 * Seeds an auth.users row + optional user_roles row, then returns a TestUser
 * with a pre-minted JWT and a Supabase client bound to that JWT.
 *
 * Role strings are inline literals (not imported from src/lib/roles.ts) — see module doc.
 * The Supabase admin API assigns a random UUID; we store the actual ID so teardown
 * can reliably delete it.
 */
export async function createTestUser(opts: {
  email: string;
  role: "super_admin" | "org_manager" | "tenant" | null;
  scopeId?: string | null;
  /**
   * Defaults to 'org' for the staff roles and 'tenant' for the tenant role;
   * the role-aware CHECK on user_roles (migration 20261118100100) pairs each
   * role with its scope type. `microgrid` is inert enum residue from #316,
   * removed from the permission model by #321 — the CHECK pairs it only with
   * `ems_operator`, which nothing grants any more. Do not seed either.
   */
  scopeType?: "org" | "tenant";
  /**
   * Additional role rows to seed for the same user. The one-row-per-user
   * invariant went away with #316 and has not come back: `user_roles` is
   * UNIQUE (user_id, role, scope_type, scope_id), and every RLS helper reads
   * through EXISTS(...), which is multi-row-safe.
   */
  extraRoles?: {
    role: "super_admin" | "org_manager" | "tenant";
    scopeType: "org" | "tenant";
    scopeId: string | null;
  }[];
}): Promise<TestUser> {
  const svc = await serviceClient();

  // Create the auth user. The admin API generates a UUID automatically.
  const { data: created, error: userError } = await svc.auth.admin.createUser({
    email: opts.email,
    password: `test-pw-${Date.now()}`,
    email_confirm: true,
    user_metadata: {},
    app_metadata: {},
  });

  if (userError) {
    throw new Error(
      `[RLS tests] Failed to create auth user ${opts.email}: ${userError.message}`
    );
  }

  if (!created?.user) {
    throw new Error(`[RLS tests] No user returned for ${opts.email}`);
  }

  const userId = created.user.id;

  // Seed user_roles row if a role is provided.
  if (opts.role) {
    const { error: roleError } = await svc.from("user_roles").insert({
      user_id: userId,
      role: opts.role,
      scope_type: opts.scopeType ?? (opts.role === "tenant" ? "tenant" : "org"),
      scope_id: opts.role === "super_admin" ? null : (opts.scopeId ?? null),
    });
    if (roleError) {
      throw new Error(
        `[RLS tests] Failed to insert user_roles for ${opts.email}: ${roleError.message}`
      );
    }
  }

  for (const extra of opts.extraRoles ?? []) {
    const { error: extraErr } = await svc.from("user_roles").insert({
      user_id: userId,
      role: extra.role,
      scope_type: extra.scopeType,
      scope_id: extra.scopeId,
    });
    if (extraErr) {
      throw new Error(
        `[RLS tests] Failed to insert extra user_roles (${extra.role}@${extra.scopeType}) for ${opts.email}: ${extraErr.message}`
      );
    }
  }

  const jwt = await mintUserJwt(userId);
  return { userId, jwt, client: clientAs(jwt) };
}

/**
 * Removes all test data inserted during the test run.
 * Deletes auth users by email (cascades to user_roles).
 * Deletes orgs by ID (cascades to communities → microgrids → ... → billing_line_items).
 */
export async function cleanupTestData(opts: {
  orgIds: string[];
  userEmails: string[];
}): Promise<void> {
  const svc = await serviceClient();

  // Delete auth users by email (admin API lookup then delete).
  const { data: userList } = await svc.auth.admin.listUsers({ perPage: 1000 });
  for (const email of opts.userEmails) {
    const user = userList?.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
    if (user) {
      await svc.auth.admin.deleteUser(user.id);
    }
  }

  // Delete orgs — cascades to everything underneath. The database refuses
  // to delete an org that still holds closed billing or billing with
  // recorded payments (20261103160000), whoever asks; those are purged as
  // the database owner instead.
  const kept: string[] = [];
  for (const orgId of opts.orgIds) {
    const { error } = await svc.from("organizations").delete().eq("id", orgId);
    if (error && isPeriodKeptError(error)) kept.push(orgId);
  }
  purgeOrganizationsAsOwner(kept);
}

// ── Database-owner access (fixture cleanup) ───────────────────────────────

/**
 * Runs one SQL statement against the local database as its owner
 * (`postgres`), through `supabase db query`. PostgREST never connects as
 * the owner, so this is the only way a suite can do owner-only work: purge
 * fixtures the billing retention guards keep, or check what the guards do
 * to the owner itself. `supabase db query` sends one statement, so several
 * steps go in one `DO` block, which also makes them atomic.
 *
 * Uses whichever `supabase` comes first on PATH (see dek-bootstrap.test.ts)
 * and the local project in the working directory, or SUPABASE_WORKDIR.
 */
export function runAsDatabaseOwner(sql: string): {
  ok: boolean;
  stdout: string;
  output: string;
} {
  // The SQL goes in a file, not an argument: Linux caps one argument at
  // 128 KiB (E2BIG), which a long DO block passes on CI though not on macOS.
  const dir = mkdtempSync(join(tmpdir(), "mgm-owner-sql-"));
  const file = join(dir, "query.sql");
  writeFileSync(file, sql, "utf8");
  let result: SpawnSyncReturns<string>;
  try {
    result = spawnSync(
      "supabase",
      ["db", "query", "--agent=no", "-o", "json", "--file", file],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 60_000 }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (result.error) {
    throw new Error(
      `[RLS tests] Could not run the supabase CLI for owner SQL: ${result.error.message}`
    );
  }
  return {
    ok: result.status === 0,
    stdout: result.stdout,
    output: `${result.stdout}${result.stderr}`,
  };
}

type OwnerQueryResult = ReturnType<typeof runAsDatabaseOwner>;

/** `runAsDatabaseOwner` in a connection of its own, without waiting for it. */
export function runAsDatabaseOwnerInBackground(sql: string): {
  done: Promise<OwnerQueryResult>;
  finished: () => boolean;
} {
  let finished = false;
  const done = new Promise<OwnerQueryResult>((resolve, reject) => {
    const child = spawn("supabase", ["db", "query", "--agent=no", "-o", "json", sql]);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (err) =>
      reject(new Error(`[RLS tests] Could not run the supabase CLI for owner SQL: ${err.message}`))
    );
    child.on("close", (code) => {
      finished = true;
      resolve({ ok: code === 0, stdout, output: `${stdout}${stderr}` });
    });
  });
  return { done, finished: () => finished };
}

let raceLockKey = 970_000;

/**
 * Races two connections deterministically. `holderSql` runs as the database
 * owner in a transaction of its own and takes its row locks. Once it holds
 * them, `contender` runs (an API call through PostgREST). The holder commits
 * only after another backend is waiting on its transaction, so the
 * contender's statement is known to have blocked on the holder's locks
 * rather than finished before them. The holder fails after 30 seconds if
 * nothing waits on it; that failure means the contender never touched the
 * locked rows.
 *
 * `holderSql` is one or more PL/pgSQL statements, each ending in `;`.
 */
export async function raceAgainstHeldTransaction<T>(
  holderSql: string,
  contender: () => PromiseLike<T>
): Promise<{ holder: OwnerQueryResult; contender: T }> {
  const key = raceLockKey++;
  const holder = runAsDatabaseOwnerInBackground(
    [
      "DO $race$",
      "DECLARE",
      "  deadline timestamptz := clock_timestamp() + interval '30 seconds';",
      "BEGIN",
      holderSql,
      // Tells the test the locks are held. Released at commit.
      `  PERFORM pg_advisory_xact_lock(${key});`,
      "  LOOP",
      "    EXIT WHEN EXISTS (",
      "      SELECT 1 FROM pg_locks",
      "      WHERE locktype = 'transactionid'",
      "        AND transactionid = pg_current_xact_id()::xid",
      "        AND NOT granted",
      "    );",
      "    IF clock_timestamp() > deadline THEN",
      "      RAISE EXCEPTION 'race holder: nothing waited on this transaction';",
      "    END IF;",
      "    PERFORM pg_sleep(0.05);",
      "  END LOOP;",
      "END",
      "$race$",
    ].join("\n")
  );

  const started = Date.now();
  for (;;) {
    const probe = runAsDatabaseOwner(
      `SELECT count(*)::int AS held FROM pg_locks
       WHERE locktype = 'advisory' AND objid = ${key} AND objsubid = 1 AND granted`
    );
    if (probe.ok && (JSON.parse(probe.stdout) as { held: number }[])[0]?.held === 1) break;
    if (holder.finished()) {
      throw new Error(`[RLS tests] Race holder ended before taking its locks:\n${(await holder.done).output}`);
    }
    if (Date.now() - started > 20_000) {
      throw new Error("[RLS tests] Race holder did not take its locks within 20 seconds");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const contenderResult = await contender();
  return { holder: await holder.done, contender: contenderResult };
}

/**
 * The triggers that refuse deleting closed billing or billing with recorded
 * payments, which a purge disables inside its own statement. A purge fails
 * if one of them is renamed or dropped, so update this list in the same
 * commit as the migration that does it.
 */
const BILLING_RETENTION_TRIGGERS: ReadonlyArray<readonly [table: string, trigger: string]> = [
  ["organizations", "trg_billing_kept_before_delete"],
  ["communities", "trg_billing_kept_before_delete"],
  ["microgrids", "trg_billing_kept_before_delete"],
  ["billing_periods", "trg_billing_period_before_delete_guard"],
  ["billing_line_items", "trg_billing_line_item_before_delete_guard"],
  ["payment_attempts", "trg_payment_record_kept"],
  ["payment_events", "trg_payment_record_kept"],
];

const FIXTURE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Deletes fixture organizations, with everything that cascades from them,
 * as the database owner with the billing retention triggers disabled. The
 * triggers are disabled and re-enabled inside one statement, so no other
 * session ever sees them off. Also deletes the organizations'
 * payment_merchant_versions rows, whose foreign key does not cascade.
 *
 * Test cleanup only: nothing in the application has, or needs, a way to do this.
 */
export function purgeOrganizationsAsOwner(orgIds: string[]): void {
  if (orgIds.length === 0) return;
  for (const id of orgIds) {
    if (!FIXTURE_UUID_RE.test(id)) {
      throw new Error(`[RLS tests] Not a fixture organization id: ${id}`);
    }
  }
  const ids = `ARRAY[${orgIds.map((id) => `'${id}'`).join(", ")}]::uuid[]`;
  const toggle = (action: "DISABLE" | "ENABLE") =>
    BILLING_RETENTION_TRIGGERS.map(
      ([table, trigger]) => `  ALTER TABLE ${table} ${action} TRIGGER ${trigger};`
    ).join("\n");
  const result = runAsDatabaseOwner(
    [
      "DO $purge$",
      "BEGIN",
      toggle("DISABLE"),
      `  DELETE FROM payment_merchant_versions WHERE org_id = ANY (${ids});`,
      `  DELETE FROM organizations WHERE id = ANY (${ids});`,
      toggle("ENABLE"),
      "END",
      "$purge$",
    ].join("\n")
  );
  if (!result.ok) {
    throw new Error(`[RLS tests] Owner purge of ${orgIds.join(", ")} failed:\n${result.output}`);
  }
}
