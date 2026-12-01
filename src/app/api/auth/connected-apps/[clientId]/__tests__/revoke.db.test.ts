/**
 * Revoking a connected app from Connected apps, end to end on the job's own
 * Supabase (#273; ADR-008 decision 4; #267's criterion).
 *
 * A client signs in through Supabase Auth's OAuth server as `mgm login`
 * does (authorize, the person's approval with their browser session, the
 * approval record MGM's consent page writes, and the code exchanged with
 * its PKCE verifier), twice, as from two machines. The person then revokes
 * it through the real route handler, whose cookie client is the person's
 * own browser session (only createClient is stood in for, with that
 * session), and the revoke goes to the real Supabase Auth.
 *
 * Cases: after the revoke, both of the client's refreshes fail, Supabase
 * Auth refuses its access token, MGM's middleware answers its token 401, the
 * consent is revoked and the list is empty, while the browser session still
 * works; a second revoke answers 404 not_connected; and the client's own
 * operator token, which middleware passes to the route, is refused there
 * with 403 browser_only and revokes nothing.
 *
 * Opt-out: SKIP_RLS_TESTS=1, for running without a local Supabase.
 */
import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import {
  LOCAL_SUPABASE_URL,
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  mintServiceRoleJwt,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  testAnonKey,
} from "@/lib/supabase/__tests__/rls.helpers";
import { listConnectedApps } from "@/lib/auth/connected-apps";

/** The route's cookie client: the person's own browser session. */
let cookieClient: SupabaseClient | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!cookieClient) throw new Error("[revoke] no cookie session set");
    return cookieClient;
  },
}));

const skip = shouldSkip();
const APP = "http://127.0.0.1:3000";
const REDIRECT_URI = `${APP}/oauth/code`;

const F = { org: "27300000-0000-4000-8000-000000000001" };
const EMAIL = { staff: "connected-apps-revoke-staff@test.local" };

type Session = { accessToken: string; refreshToken: string };
let svc: SupabaseClient;
let userId = "";
let browser: SupabaseClient;
let browserToken = "";
let clientId = "";

async function auth(method: string, path: string, opts: { token?: string; json?: object; form?: Record<string, string>; apikey?: string } = {}) {
  const headers: Record<string, string> = { apikey: opts.apikey ?? testAnonKey()! };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.json) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(opts.form).toString();
  }
  const res = await fetch(`${LOCAL_SUPABASE_URL}/auth/v1${path}`, { method, headers, body, redirect: "manual" });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = { text };
  }
  return { status: res.status, headers: res.headers, body: parsed };
}

async function admin(method: string, path: string, json?: object) {
  const key = await mintServiceRoleJwt();
  return auth(method, path, { token: key, apikey: key, json });
}

/** A whole client sign-in for the person, as `mgm login` does it. */
async function signIn(): Promise<Session> {
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: randomBytes(24).toString("base64url"),
    scope: "email",
  });
  const authorize = await auth("GET", `/oauth/authorize?${query}`);
  expect(authorize.status, JSON.stringify(authorize.body)).toBeGreaterThanOrEqual(300);
  const authorizationId = new URL(authorize.headers.get("location")!).searchParams.get("authorization_id")!;
  const details = await auth("GET", `/oauth/authorizations/${authorizationId}`, { token: browserToken });
  expect(details.status, JSON.stringify(details.body)).toBe(200);
  let redirect = details.body.redirect_url as string | undefined;
  if (!redirect) {
    const consent = await auth("POST", `/oauth/authorizations/${authorizationId}/consent`, {
      token: browserToken,
      json: { action: "approve" },
    });
    expect(consent.status, JSON.stringify(consent.body)).toBe(200);
    redirect = consent.body.redirect_url as string;
  }
  const { error } = await svc.from("mgm_client_approvals").insert({ user_id: userId, client_id: clientId });
  expect(error).toBeNull();
  const token = await auth("POST", "/oauth/token", {
    form: {
      grant_type: "authorization_code",
      code: new URL(redirect).searchParams.get("code")!,
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    },
  });
  expect(token.status, JSON.stringify(token.body)).toBe(200);
  return { accessToken: token.body.access_token as string, refreshToken: token.body.refresh_token as string };
}

async function refresh(session: Session): Promise<number> {
  const res = await auth("POST", "/oauth/token", {
    form: { grant_type: "refresh_token", refresh_token: session.refreshToken, client_id: clientId },
  });
  if (res.status === 200) {
    session.accessToken = res.body.access_token as string;
    session.refreshToken = res.body.refresh_token as string;
  }
  return res.status;
}

/** Revoke from Connected apps: the route, called from this site with the person's browser session. */
async function revokeFromPage(id = clientId) {
  cookieClient = browser;
  const { DELETE } = await import("../route");
  return DELETE(
    new NextRequest(`${APP}/api/auth/connected-apps/${id}`, { method: "DELETE", headers: { "sec-fetch-site": "same-origin" } }),
    { params: Promise.resolve({ clientId: id }) }
  );
}

/** The headers NextResponse.next() passes on to the route (x-middleware-override-headers). */
function passedOn(res: Response): Headers | null {
  if (res.headers.get("x-middleware-next") !== "1") return null;
  const names = (res.headers.get("x-middleware-override-headers") ?? "").split(",").filter(Boolean);
  const headers = new Headers();
  for (const name of names) headers.set(name, res.headers.get(`x-middleware-request-${name}`) ?? "");
  return headers;
}

/** A bearer request through the real middleware; the headers it passes on, or its own answer. */
async function throughMiddleware(method: string, path: string, token: string) {
  const { middleware } = await import("@/middleware");
  const res = await middleware(new NextRequest(`${APP}${path}`, { method, headers: { authorization: `Bearer ${token}` } }));
  return { res, headers: passedOn(res) };
}

function consentLive(): boolean | null {
  const result = runAsDatabaseOwner(
    `SELECT revoked_at IS NULL AS live FROM auth.oauth_consents WHERE user_id = '${userId}' AND client_id = '${clientId}'`
  );
  expect(result.ok, result.output).toBe(true);
  const rows = JSON.parse(result.stdout) as { live: boolean }[];
  return rows.length === 0 ? null : rows[0].live;
}

describe.skipIf(skip)("revoking a connected app from Connected apps (#273)", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    await assertEnvironmentReady();
    vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", LOCAL_SUPABASE_URL);
    vi.stubEnv("MGM_PUBLIC_SUPABASE_ANON_KEY", testAnonKey()!);
    vi.stubEnv("MGM_CLIENT_TOKENS", "");
    // Keys the mark middleware passes on (CI exports no service-role key).
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", await mintServiceRoleJwt());
    vi.spyOn(console, "info").mockImplementation(() => {});
    svc = await serviceClient();
    await cleanupTestData({ orgIds: [F.org], userEmails: Object.values(EMAIL) });

    const { error: orgError } = await svc.from("organizations").insert({ id: F.org, name: "Connected apps org" });
    if (orgError) throw new Error(`[fixture] organizations: ${orgError.message}`);
    const staff = await createTestUser({ email: EMAIL.staff, role: "org_manager", scopeId: F.org });
    userId = staff.userId;

    // The person's browser session, made as MGM makes one: an emailed link.
    const { data: link, error: linkError } = await svc.auth.admin.generateLink({ type: "magiclink", email: EMAIL.staff });
    expect(linkError).toBeNull();
    browser = createClient(LOCAL_SUPABASE_URL, testAnonKey()!, { auth: { persistSession: false, autoRefreshToken: false } });
    const verified = await browser.auth.verifyOtp({ token_hash: link.properties!.hashed_token, type: "email" });
    expect(verified.error).toBeNull();
    browserToken = verified.data.session!.access_token;

    const created = await admin("POST", "/admin/oauth/clients", {
      client_name: "mgm-connected-apps-test",
      redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      token_endpoint_auth_method: "none",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    clientId = created.body.client_id as string;
    const { error } = await svc
      .from("mgm_clients")
      .insert({ client_id: clientId, kind: "operator", label: "MGM CLI (connected apps test)" });
    expect(error).toBeNull();
  }, 90_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    cookieClient = null;
    if (svc && clientId) await svc.from("mgm_clients").delete().eq("client_id", clientId);
    if (clientId) await admin("DELETE", `/admin/oauth/clients/${clientId}`);
    if (svc) await cleanupTestData({ orgIds: [F.org], userEmails: Object.values(EMAIL) });
  }, 60_000);

  it("refuses the client's own operator token at the route, which middleware passes on, and revokes nothing", async () => {
    const session = await signIn();
    const { res, headers } = await throughMiddleware("DELETE", `/api/auth/connected-apps/${clientId}`, session.accessToken);
    expect(headers, `middleware answered ${res.status}`).not.toBeNull();
    const { DELETE } = await import("../route");
    const refused = await DELETE(
      new NextRequest(`${APP}/api/auth/connected-apps/${clientId}`, { method: "DELETE", headers: headers! }),
      { params: Promise.resolve({ clientId }) }
    );
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe("browser_only");
    expect(consentLive()).toBe(true);
    expect(await refresh(session)).toBe(200);
  });

  it("ends every session of the app at once and keeps the browser session signed in", async () => {
    const first = await signIn();
    const second = await signIn();
    const before = await listConnectedApps(browser);
    expect(before).toEqual([
      expect.objectContaining({ clientId, kind: "operator", label: "MGM CLI (connected apps test)" }),
    ]);
    expect(before[0].sessions).toBeGreaterThanOrEqual(2);

    const res = await revokeFromPage();
    expect(res.status).toBe(204);

    // Both sessions are over: refresh fails, Supabase Auth and MGM refuse the tokens.
    for (const session of [first, second]) {
      expect(await refresh(session)).toBeGreaterThanOrEqual(400);
      expect((await auth("GET", "/user", { token: session.accessToken })).status).toBeGreaterThanOrEqual(400);
      const { res: gate, headers } = await throughMiddleware("GET", "/api/gui/manifest", session.accessToken);
      expect(headers).toBeNull();
      expect(gate.status).toBe(401);
    }
    expect(consentLive()).toBe(false);
    expect(await listConnectedApps(browser)).toEqual([]);

    // The browser session is untouched.
    expect((await auth("GET", "/user", { token: browserToken })).status).toBe(200);

    // A second revoke finds nothing on the person's list.
    const again = await revokeFromPage();
    expect(again.status).toBe(404);
    expect((await again.json()).code).toBe("not_connected");
  });
});
