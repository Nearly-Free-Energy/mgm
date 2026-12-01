/**
 * An administrator ending another person's connected app, end to end on
 * the job's own Supabase (#273): POST /api/users/[id]/apps/end from the
 * Users page and POST /api/tenants/[id]/access/[accessId]/apps/end from a
 * unit's access list.
 *
 * The person's client signs in through Supabase Auth's OAuth server as
 * `mgm login` does (authorize, the person's approval with their browser
 * session, the approval record MGM's consent page writes, and the code
 * exchanged with its PKCE verifier), twice, as from two machines. An
 * administrator then ends it through the real route handler with their own
 * client (only createClient is stood in for), and the end runs in the real
 * database function.
 *
 * Cases: after the end, both of the client's refreshes fail and Supabase
 * Auth refuses its access tokens, the consent is revoked, the person's
 * browser session still works, and the next sign-in asks the person to
 * approve the app again; a second end answers 200 with nothing ended. The
 * administrator's own sign-in cannot end their own app this way (409).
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
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";

/** The route's client: the administrator's own. */
let callerClient: SupabaseClient | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!callerClient) throw new Error("[end] no caller set");
    return callerClient;
  },
}));

const skip = shouldSkip();
const APP = "http://127.0.0.1:3000";
const REDIRECT_URI = `${APP}/oauth/code`;

const F = {
  org: "27310000-0000-4000-8000-000000000001",
  community: "27310000-0000-4000-8001-000000000001",
  microgrid: "27310000-0000-4000-8002-000000000001",
  unit: "27310000-0000-4000-8005-000000000001",
};
const EMAIL = {
  manager: "client-app-end-route-manager@test.local",
  peer: "client-app-end-route-peer@test.local",
  tenant: "client-app-end-route-tenant@test.local",
};

type Session = { accessToken: string; refreshToken: string };
type Person = { userId: string; email: string; browserToken: string };
let svc: SupabaseClient;
let manager: TestUser;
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

/** A browser session for `email`, made as MGM makes one: an emailed link. */
async function browserSession(email: string): Promise<string> {
  const { data: link, error } = await svc.auth.admin.generateLink({ type: "magiclink", email });
  expect(error).toBeNull();
  const browser = createClient(LOCAL_SUPABASE_URL, testAnonKey()!, { auth: { persistSession: false, autoRefreshToken: false } });
  const verified = await browser.auth.verifyOtp({ token_hash: link.properties!.hashed_token, type: "email" });
  expect(verified.error).toBeNull();
  return verified.data.session!.access_token;
}

/** A whole client sign-in for the person, as `mgm login` does it; says whether the person was asked to approve. */
async function signIn(person: Person): Promise<Session & { asked: boolean }> {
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
  const details = await auth("GET", `/oauth/authorizations/${authorizationId}`, { token: person.browserToken });
  expect(details.status, JSON.stringify(details.body)).toBe(200);
  let redirect = details.body.redirect_url as string | undefined;
  const asked = !redirect;
  if (!redirect) {
    const consent = await auth("POST", `/oauth/authorizations/${authorizationId}/consent`, {
      token: person.browserToken,
      json: { action: "approve" },
    });
    expect(consent.status, JSON.stringify(consent.body)).toBe(200);
    redirect = consent.body.redirect_url as string;
  }
  const { error } = await svc.from("mgm_client_approvals").insert({ user_id: person.userId, client_id: clientId });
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
  return { accessToken: token.body.access_token as string, refreshToken: token.body.refresh_token as string, asked };
}

async function refresh(session: Session): Promise<number> {
  const res = await auth("POST", "/oauth/token", {
    form: { grant_type: "refresh_token", refresh_token: session.refreshToken, client_id: clientId },
  });
  return res.status;
}

function consentLive(userId: string): boolean | null {
  const result = runAsDatabaseOwner(
    `SELECT revoked_at IS NULL AS live FROM auth.oauth_consents WHERE user_id = '${userId}' AND client_id = '${clientId}'`
  );
  expect(result.ok, result.output).toBe(true);
  const rows = JSON.parse(result.stdout) as { live: boolean }[];
  return rows.length === 0 ? null : rows[0].live;
}

/** The two sessions are over, the consent revoked, and the browser session still signed in. */
async function expectEnded(person: Person, sessions: Session[]): Promise<void> {
  for (const session of sessions) {
    expect(await refresh(session)).toBeGreaterThanOrEqual(400);
    expect((await auth("GET", "/user", { token: session.accessToken })).status).toBeGreaterThanOrEqual(400);
  }
  expect(consentLive(person.userId)).toBe(false);
  expect((await auth("GET", "/user", { token: person.browserToken })).status).toBe(200);
}

async function person(email: string, opts: Parameters<typeof createTestUser>[0]): Promise<Person> {
  const made = await createTestUser(opts);
  return { userId: made.userId, email, browserToken: await browserSession(email) };
}

const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe.skipIf(skip)("an administrator ends another person's connected app (#273)", { timeout: 180_000 }, () => {
  let peer: Person;
  let tenant: Person;
  let tenantAccess = "";

  beforeAll(async () => {
    await assertEnvironmentReady();
    vi.spyOn(console, "info").mockImplementation(() => {});
    svc = await serviceClient();
    await cleanupTestData({ orgIds: [F.org], userEmails: Object.values(EMAIL) });

    for (const [table, row] of [
      ["organizations", { id: F.org, name: "Client app end route org" }],
      ["communities", { id: F.community, org_id: F.org, name: "Client app end route community" }],
      ["microgrids", { id: F.microgrid, community_id: F.community, name: "Client app end route grid", currency: "UGX", timezone: "Africa/Kampala" }],
      ["tenants", { id: F.unit, microgrid_id: F.microgrid, display_name: "Unit R", unit_label: "R1", primary_phone: "+256700000501" }],
    ] as const) {
      const { error } = await svc.from(table).insert(row);
      if (error) throw new Error(`[fixture] ${table}: ${error.message}`);
    }
    manager = await createTestUser({ email: EMAIL.manager, role: "org_manager", scopeId: F.org });
    peer = await person(EMAIL.peer, { email: EMAIL.peer, role: "org_manager", scopeId: F.org });
    tenant = await person(EMAIL.tenant, { email: EMAIL.tenant, role: "tenant", scopeType: "tenant", scopeId: F.unit });
    const { data: row } = await svc.from("user_roles").select("id").eq("user_id", tenant.userId).single<{ id: string }>();
    tenantAccess = row!.id;

    const created = await admin("POST", "/admin/oauth/clients", {
      client_name: "mgm-client-app-end-test",
      redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      token_endpoint_auth_method: "none",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    clientId = created.body.client_id as string;
    const { error } = await svc.from("mgm_clients").insert({ client_id: clientId, kind: "operator", label: "MGM CLI (end test)" });
    expect(error).toBeNull();
  }, 90_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    callerClient = null;
    if (svc && clientId) await svc.from("mgm_clients").delete().eq("client_id", clientId);
    if (clientId) await admin("DELETE", `/admin/oauth/clients/${clientId}`);
    if (svc) await cleanupTestData({ orgIds: [F.org], userEmails: Object.values(EMAIL) });
  }, 60_000);

  it("from the Users page: ends every session of the app and revokes its consent, and the next sign-in asks again", async () => {
    const first = await signIn(peer);
    const second = await signIn(peer);
    expect(first.asked).toBe(true);
    expect(second.asked).toBe(false);

    callerClient = manager.client;
    const { POST } = await import("../route");
    const call = () =>
      POST(new NextRequest(`${APP}/api/users/${peer.userId}/apps/end`, json({ client_id: clientId })), {
        params: Promise.resolve({ id: peer.userId }),
      });
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sessions_ended: 2, consent_revoked: true });
    await expectEnded(peer, [first, second]);

    const again = await call();
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ sessions_ended: 0, consent_revoked: false });

    expect((await signIn(peer)).asked).toBe(true);
  });

  it("refuses the administrator's own id with 409 own_app", async () => {
    callerClient = manager.client;
    const { POST } = await import("../route");
    const res = await POST(new NextRequest(`${APP}/api/users/${manager.userId}/apps/end`, json({ client_id: clientId })), {
      params: Promise.resolve({ id: manager.userId }),
    });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("own_app");
  });

  it("from a unit's access list: ends a tenant's app by their access row", async () => {
    const first = await signIn(tenant);
    const second = await signIn(tenant);

    callerClient = manager.client;
    const { POST } = await import("@/app/api/tenants/[id]/access/[accessId]/apps/end/route");
    const res = await POST(
      new NextRequest(`${APP}/api/tenants/${F.unit}/access/${tenantAccess}/apps/end`, json({ client_id: clientId })),
      { params: Promise.resolve({ id: F.unit, accessId: tenantAccess }) }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sessions_ended: 2, consent_revoked: true });
    await expectEnded(tenant, [first, second]);
    expect((await signIn(tenant)).asked).toBe(true);
  });
});
