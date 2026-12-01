import { createHash, randomBytes } from "node:crypto";
import { expect } from "@playwright/test";
import { CONSENT_PATH } from "@/lib/auth/client-consent";
import { LOCAL_SUPABASE_URL, mintServiceRoleJwt, serviceClient, testAnonKey } from "../src/lib/supabase/__tests__/rls.helpers";

// A client of the smoke's own, registered with Supabase Auth as
// docs/setup.md registers the CLI and listed in mgm_clients as an operator
// client, and the authorize request `mgm login` starts with it (#271).
// oauth.spec.ts signs it in; tenant.spec.ts approves one to list it on
// Connected apps (#273).

export type SmokeClient = { clientId: string; redirectUri: string };

async function adminAuth(method: string, path: string, json?: object) {
  const key = await mintServiceRoleJwt();
  const res = await fetch(`${LOCAL_SUPABASE_URL}/auth/v1${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: json ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

/**
 * Registers a client named `name`, whose one return address is `redirectUri`,
 * and lists it in mgm_clients as an operator client labelled `label`.
 */
export async function registerSmokeClient(name: string, redirectUri: string, label: string): Promise<SmokeClient> {
  const created = await adminAuth("POST", "/admin/oauth/clients", {
    client_name: name,
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    token_endpoint_auth_method: "none",
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const clientId = created.body.client_id as string;
  const svc = await serviceClient();
  const { error } = await svc.from("mgm_clients").insert({ client_id: clientId, kind: "operator", label });
  expect(error).toBeNull();
  return { clientId, redirectUri };
}

/** Removes the client; the person's approval records go with it (ON DELETE CASCADE). */
export async function removeSmokeClient(clientId: string) {
  if (!clientId) return;
  const svc = await serviceClient();
  await svc.from("mgm_clients").delete().eq("client_id", clientId);
  await adminAuth("DELETE", `/admin/oauth/clients/${clientId}`);
}

/**
 * What `mgm login` does first: the authorize request, with PKCE and a state
 * of its own. Answers the consent page's path, with its authorization id.
 */
export async function startLogin({ clientId, redirectUri }: SmokeClient) {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state,
    scope: "email",
  });
  const res = await fetch(`${LOCAL_SUPABASE_URL}/auth/v1/oauth/authorize?${query}`, {
    headers: { apikey: testAnonKey()! },
    redirect: "manual",
  });
  expect(res.status, await res.text()).toBeGreaterThanOrEqual(300);
  // Supabase Auth names the consent page under its site_url; this server is
  // on another port, so only the path and the id are taken.
  const location = new URL(res.headers.get("location")!);
  expect(location.pathname).toBe(CONSENT_PATH);
  const authorizationId = location.searchParams.get("authorization_id");
  expect(authorizationId).toBeTruthy();
  return { verifier, state, consent: `${CONSENT_PATH}?${new URLSearchParams({ authorization_id: authorizationId! })}` };
}
