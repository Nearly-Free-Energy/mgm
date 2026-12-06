/**
 * The disposable seeded installation the evaluation runs on
 * (docs/agent-evaluation.md § 2), driven as its operator drives it: signed
 * in as the seeded organization manager, through the app's own routes over
 * HTTP, with that person's session cookie. Starts, assists and cancels go
 * through the same routes as the investigation page's actions; the stored
 * result and the run record are read through PostgREST with the same
 * session, so row-level security applies as it does to the person.
 *
 * Guards, as scripts/seed-investigation-cases.sh has them:
 * - Supabase's address and keys come only from `supabase status` in this
 *   checkout (SUPABASE_WORKDIR picks the stack), never from an option, and the
 *   address must be loopback; so must the app's.
 * - The service role key is used for one thing: an email sign-in link for
 *   the seeded manager, `investigations-manager@example.org`, whose account
 *   id must be the seed's. No password is involved; the access-token hook
 *   accepts the link's session as it accepts any sign-in by email.
 * - The two seeded organizations must answer, or nothing runs.
 *
 * The session's tokens live in this process's memory only, are sent only to
 * the loopback app and Supabase, and are never written or printed.
 */
import { spawnSync } from "node:child_process";
import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { CaseKey, CaseDay } from "../../src/lib/operations/evaluation/index.ts";
import type { CaseTarget, Installation, RouteAnswer, RunRow } from "./batch.ts";

/** The seed's manager and organizations (supabase/scripts/seed-investigation-cases.sql, src/lib/metering/fixture/case-ids.ts). */
export const SEEDED_MANAGER = { email: "investigations-manager@example.org", id: "00000000-0000-4000-8000-0000000f0001" };
export const SEEDED_ORGANIZATIONS = ["00000000-0000-4000-8000-0000000c00a0", "00000000-0000-4000-8000-0000000c00b0"];
const microgridId = (nn: string) => `00000000-0000-4000-8000-0000000c00${nn}`;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/**
 * Longer than the assist route can take: the loop's own wall-clock budget is
 * 120 seconds (REGISTERED_BUDGETS in src/lib/operations/assisted-wiring.ts)
 * and the route's `maxDuration` is 300. If either is raised past this, raise
 * this too, or every longer run is read without its answer (the batch still
 * reads its result and figures from the database, but not its stop reason).
 */
const REQUEST_TIMEOUT_MS = 330_000;
/** Refresh the session this long before it expires, so middleware never has to (it would spend the refresh token). */
const REFRESH_MARGIN_MS = 10 * 60_000;

/** `url` if it is an http(s) address on this machine with nothing but a host, port and path. */
/**
 * Minutes after which a run still reserved is expired: `c_stale` in migration
 * 20261130120000, which `ASSISTANT_RUN_STALE_MINUTES` (src/lib/operations/assistant-run.ts)
 * also copies. The runner resolves no `@/` import, so it keeps its own copy, pinned to
 * that constant by evaluation-runner.test.ts; if `c_stale` changes, change both.
 */
export const RUN_STALE_MINUTES = 10;

/** A run record's status as the runner reads it: a reservation at or past the stale margin is `expired`, as the next reserve writes it, so the runner never waits on a run that crashed. */
export function runStatus(status: string, startedAt: string, nowMs: number): string {
  if (status !== "running") return status;
  const started = Date.parse(startedAt);
  return Number.isFinite(started) && started <= nowMs - RUN_STALE_MINUTES * 60_000 ? "expired" : "running";
}

export function loopbackUrl(url: string, what: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${what} is not a URL`);
  }
  if (!["http:", "https:"].includes(parsed.protocol) || !LOOPBACK.has(parsed.hostname) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(`${what} must be an http address on this machine (localhost, 127.0.0.1 or [::1]); the evaluation runs only on a disposable local installation`);
  }
  return parsed;
}

/** API_URL and the two keys, from `supabase status -o env` run in `repoRoot`. */
export function supabaseStatus(repoRoot: string): { apiUrl: string; anonKey: string; serviceKey: string } {
  const status = spawnSync("npx", ["--no-install", "supabase", "status", "-o", "env"], { cwd: repoRoot, encoding: "utf8" });
  if (status.status !== 0) throw new Error("`supabase status` failed: start the local stack the seed was loaded into (docs/setup.md, \"Investigation cases\")");
  const env = Object.fromEntries(
    status.stdout
      .split("\n")
      .map((line) => /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim()))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => [m[1], m[2]])
  );
  const apiUrl = env.API_URL;
  const anonKey = env.ANON_KEY ?? env.PUBLISHABLE_KEY;
  const serviceKey = env.SERVICE_ROLE_KEY ?? env.SECRET_KEY;
  if (!apiUrl || !anonKey || !serviceKey) throw new Error("`supabase status` did not give API_URL and both keys");
  loopbackUrl(apiUrl, "Supabase's API_URL");
  return { apiUrl, anonKey, serviceKey };
}

type Cookie = { name: string; value: string };

export type HttpInstallation = Installation & {
  /** Each case's microgrid and organization, read as the manager. Refuses a microgrid the manager cannot see. */
  targets(days: Readonly<Record<string, CaseDay>>, keys: readonly CaseKey[]): Promise<CaseTarget[]>;
};

/** Signs in as the seeded manager and checks the app sees the session in both seeded organizations. */
export async function openInstallation(options: { repoRoot: string; appUrl: string; cookieName?: string }): Promise<HttpInstallation> {
  const app = loopbackUrl(options.appUrl, "--app-url");
  const { apiUrl, anonKey, serviceKey } = supabaseStatus(options.repoRoot);

  const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  // Look the account up first: for an address with no account, generate_link
  // makes one, and the runner must not create an account on a stack that is
  // not the seeded one.
  const account = await admin.auth.admin.getUserById(SEEDED_MANAGER.id);
  if (account.error || account.data.user?.email?.toLowerCase() !== SEEDED_MANAGER.email) {
    throw new Error(`the seeded manager (${SEEDED_MANAGER.email}) is not on this Supabase: is the investigation seed loaded? (scripts/seed-investigation-cases.sh --disposable)`);
  }
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email: SEEDED_MANAGER.email });
  if (link.error || !link.data.properties?.hashed_token) {
    throw new Error(`no sign-in link for ${SEEDED_MANAGER.email}: is the investigation seed loaded? (scripts/seed-investigation-cases.sh --disposable)`);
  }

  const jar = new Map<string, string>();
  const session: SupabaseClient = createServerClient(apiUrl, anonKey, {
    cookies: {
      getAll: () => [...jar].map(([name, value]): Cookie => ({ name, value })),
      setAll: (cookies) => {
        for (const { name, value, options: set } of cookies) {
          if (value === "" || set?.maxAge === 0) jar.delete(name);
          else jar.set(name, value);
        }
      },
    },
    ...(options.cookieName ? { cookieOptions: { name: options.cookieName } } : {}),
  });
  const verified = await session.auth.verifyOtp({ token_hash: link.data.properties.hashed_token, type: "email" });
  if (verified.error || verified.data.user?.id !== SEEDED_MANAGER.id) {
    throw new Error(`the sign-in link did not give the seeded manager's session (account ${SEEDED_MANAGER.id}); this is not the seeded installation`);
  }

  const fresh = async () => {
    const { data } = await session.auth.getSession();
    const expires = (data.session?.expires_at ?? 0) * 1000;
    if (expires - Date.now() < REFRESH_MARGIN_MS) {
      const refreshed = await session.auth.refreshSession();
      if (refreshed.error) throw new Error("the manager's session could not be refreshed; run the runner again");
    }
  };

  const request = async (method: "GET" | "POST" | "PATCH", route: string, body?: unknown): Promise<RouteAnswer> => {
    await fresh();
    try {
      const response = await fetch(new URL(route, app), {
        method,
        headers: {
          cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const text = await response.text();
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      return { status: response.status, body: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {} };
    } catch {
      return { status: 0, body: { code: "network_error" } };
    }
  };

  const plugins = async (organizationId: string) => {
    const answer = await request("GET", `/api/organizations/${organizationId}/plugins`);
    if (answer.status === 401) {
      throw new Error(
        `the app at ${app.origin} did not see the manager's session. Check that it runs against this Supabase (its MGM_PUBLIC_SUPABASE_URL is ${apiUrl}), or pass the cookie name it reads with --cookie-name`
      );
    }
    if (answer.status !== 200 || !Array.isArray(answer.body.plugins)) {
      throw new Error(`organization ${organizationId}'s plugins did not answer (${answer.status}): is the investigation seed loaded?`);
    }
    return answer.body.plugins as { name: string; enabled: boolean }[];
  };
  for (const organization of SEEDED_ORGANIZATIONS) await plugins(organization);

  const base = (target: CaseTarget) => `/api/microgrids/${target.microgridId}/investigations`;

  return {
    async targets(days, keys) {
      const ids = [...new Set(keys.map((k) => microgridId(days[k].microgrid)))];
      const { data, error } = await session.from("microgrids").select("id, communities!inner(org_id)").in("id", ids);
      if (error) throw new Error("the case microgrids could not be read as the manager");
      const orgOf = new Map(
        (data as unknown as { id: string; communities: { org_id: string } }[]).map((row) => [row.id, row.communities.org_id])
      );
      return keys.map((key) => {
        const id = microgridId(days[key].microgrid);
        const organizationId = orgOf.get(id);
        if (!organizationId || !SEEDED_ORGANIZATIONS.includes(organizationId)) {
          throw new Error(`${key}'s microgrid ${id} is not one of the seeded organizations' that the manager can see`);
        }
        return { key, microgridId: id, organizationId, date: days[key].date };
      });
    },
    async pluginEnabled(organizationId, plugin) {
      return (await plugins(organizationId)).some((p) => p.name === plugin && p.enabled);
    },
    setPlugin: (organizationId, plugin, enabled) => request("PATCH", `/api/organizations/${organizationId}/plugins`, { plugin, enabled }),
    start: (target, assist) => request("POST", base(target), assist ? { date: target.date, assist: true } : { date: target.date }),
    assist: (target, id) => request("POST", `${base(target)}/${id}/assist`, {}),
    cancel: (target, id) => request("POST", `${base(target)}/${id}/cancel`, {}),
    async readInvestigation(id) {
      await fresh();
      const { data, error } = await session.from("operations").select("status, result").eq("id", id).maybeSingle();
      if (error) throw new Error("the investigation could not be read");
      return (data as { status: string; result: unknown } | null) ?? null;
    },
    async readRun(id): Promise<RunRow | null> {
      await fresh();
      const { data, error } = await session
        .from("operation_agent_runs")
        .select("harness_id, harness_version, model_config_id, status, started_at, tool_calls, input_tokens, output_tokens, cost_micro, latency_ms")
        .eq("operation_id", id)
        .maybeSingle();
      if (error) throw new Error("the run record could not be read");
      if (!data) return null;
      const row = data as Record<string, unknown>;
      // An unfinished record holds 0 in every figure column
      // (operation_agent_runs_unfinished_has_no_figures): unknown, not zero.
      const status = runStatus(String(row.status), String(row.started_at), Date.now());
      const unfinished = status === "running" || status === "expired";
      const figure = (v: unknown) => (!unfinished && typeof v === "number" ? v : null);
      return {
        harnessId: String(row.harness_id),
        harnessVersion: String(row.harness_version),
        modelConfigId: String(row.model_config_id),
        status,
        toolCalls: figure(row.tool_calls),
        inputTokens: figure(row.input_tokens),
        outputTokens: figure(row.output_tokens),
        costMicro: figure(row.cost_micro),
        latencyMs: figure(row.latency_ms),
      };
    },
    async capFreesAt(organizationId) {
      await fresh();
      const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
      const { data } = await session
        .from("operation_agent_runs")
        .select("started_at")
        .eq("org_id", organizationId)
        .gt("started_at", since)
        .order("started_at", { ascending: true })
        .limit(1);
      const first = (data as { started_at: string }[] | null)?.[0]?.started_at;
      return first ? new Date(new Date(first).getTime() + 24 * 3_600_000).toISOString() : null;
    },
    now: () => performance.now(),
  };
}
