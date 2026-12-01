/**
 * Checks a bearer token with Supabase Auth (ADR-008 decision 6). Middleware
 * calls it for every request that carries one, before any route runs: first
 * the token's signature against the project's published signing keys, then
 * Supabase Auth's own answer about it.
 */
import { createClient } from "@supabase/supabase-js";
import { callerFromClaims, claimsOfToken, type Caller, type CallerRefusal } from "./caller";

export type BearerCheck =
  | { ok: true; caller: Exclude<Caller, { kind: "browser" }>; userId: string }
  | {
      ok: false;
      /**
       * `auth_refused`: Supabase Auth answered and does not accept the token
       * (a revoked client, an expired token). `auth_unavailable`: it gave no
       * answer about the token (see authUnavailable), so the token may still
       * be good; middleware answers 503 rather than 401, so a client retries
       * instead of signing the person in again.
       */
      reason: CallerRefusal | "auth_refused" | "auth_unavailable";
    };

/**
 * The project's published signing keys (`/auth/v1/.well-known/jwks.json`),
 * the ES256 keys only, by key id. Supabase Auth signs every access token with
 * one of them when the project's current key is ES256. Middleware's
 * getClaims() verifies the session cookie against the same published keys,
 * but also verifies an RSA key and asks Auth instead (getUser()) for a
 * shared-secret token or a key id the published set lacks, where
 * verifyBearer refuses: if the project moves to another algorithm or a
 * shared-secret key, every bearer token is refused here as `auth_refused`
 * while browser sessions keep working. Revisit this with middleware's
 * getClaims() note (auth-js v2's behaviour; if it stops falling back,
 * revisit both).
 *
 * A set is used for KEYS_TTL_MS, then fetched again, so a key the endpoint
 * stops serving stops verifying tokens within KEYS_TTL_MS, provided the
 * answer still lists a usable key (an answer with none keeps the last set,
 * and Supabase Auth then refuses the dropped key's tokens at GET /user). A
 * token naming a key id the set lacks fetches the keys again first, once the
 * set is at least KEYS_RETRY_MS old (newKeyMayBePublished), so a key is
 * picked up within about KEYS_RETRY_MS of the endpoint serving it, and the
 * keys are fetched at most once per KEYS_RETRY_MS whatever key ids callers
 * send. The endpoint lags the project: Supabase's edge caches it for 10
 * minutes (its signing keys guide), so docs/setup.md's rotation note keeps a
 * standby key published for that plus KEYS_TTL_MS before rotating; if that
 * cache's lifetime changes, revisit the note. This relies on Supabase
 * publishing a key before it signs with it; if a token's key could be
 * published only after the token is used, revisit.
 */
export const KEYS_TTL_MS = 10 * 60_000;
/**
 * How long a fetch of the keys that gave no usable key is remembered before
 * trying again, and the least age of a set that a token naming an unknown
 * key id fetches again.
 */
export const KEYS_RETRY_MS = 30_000;

/** A set holding at least one key: an answer with none never replaces one. */
type SigningKeys = { url: string; keys: Map<string, CryptoKey>; fetchedAt: number };
/**
 * The last fetch that gave no usable key. `failed`: no answer, an error
 * status, or a body that is not a key set. `empty`: a key set with no ES256
 * P-256 signing key that imports, which is what a project whose current key
 * is not ES256 publishes.
 */
type KeysFailure = { url: string; at: number; kind: "failed" | "empty" };
let signingKeys: SigningKeys | undefined;
let keysFailedAt: KeysFailure | undefined;
let keysInFlight: { url: string; promise: Promise<void> } | undefined;

/** For tests: forget the cached keys. */
export function resetSigningKeysForTests(): void {
  signingKeys = undefined;
  keysFailedAt = undefined;
  keysInFlight = undefined;
}

type KeysAnswer = { keys: Map<string, CryptoKey> } | { kind: KeysFailure["kind"]; detail: string };

async function fetchSigningKeys(url: string): Promise<KeysAnswer> {
  try {
    const res = await boundedFetch(`${url}/auth/v1/.well-known/jwks.json`);
    if (!res.ok) return { kind: "failed", detail: `HTTP ${res.status}` };
    const body: unknown = await res.json();
    const listed = typeof body === "object" && body !== null ? (body as { keys?: unknown }).keys : undefined;
    if (!Array.isArray(listed)) return { kind: "failed", detail: "the answer is not a key set" };
    const keys = new Map<string, CryptoKey>();
    for (const jwk of listed) {
      if (typeof jwk !== "object" || jwk === null) continue;
      const k = jwk as JsonWebKey & { kid?: unknown; use?: unknown };
      if (typeof k.kid !== "string" || k.kty !== "EC" || k.crv !== "P-256") continue;
      if (k.alg !== undefined && k.alg !== "ES256") continue;
      if (k.use !== undefined && k.use !== "sig") continue;
      try {
        const key = await crypto.subtle.importKey(
          "jwk",
          { kty: "EC", crv: "P-256", x: k.x, y: k.y },
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["verify"],
        );
        keys.set(k.kid, key);
      } catch {
        // A key that does not import verifies nothing; the others still do.
      }
    }
    if (keys.size === 0) return { kind: "empty", detail: `${listed.length} key(s) listed, none an ES256 P-256 signing key` };
    return { keys };
  } catch (error) {
    return { kind: "failed", detail: error instanceof Error ? error.name : "unknown error" };
  }
}

/**
 * Fetches the keys, or joins the fetch already under way. An answer with a
 * usable key replaces the set; any other answer keeps the set it had and is
 * remembered (keysFailedAt), so nothing fetches again for KEYS_RETRY_MS, and
 * is logged once, which is therefore at most once per KEYS_RETRY_MS.
 */
function refreshSigningKeys(url: string): Promise<void> {
  if (keysInFlight?.url === url) return keysInFlight.promise;
  const promise = fetchSigningKeys(url).then((answer) => {
    if ("keys" in answer) {
      signingKeys = { url, keys: answer.keys, fetchedAt: Date.now() };
      keysFailedAt = undefined;
    } else {
      keysFailedAt = { url, at: Date.now(), kind: answer.kind };
      const kept = signingKeys?.url === url ? "keeping the last keys fetched" : "no keys to check client tokens with";
      console.error(`[bearer] the project's signing keys gave no usable key (${answer.detail}); ${kept}, trying again after ${KEYS_RETRY_MS / 1000} s`);
    }
    if (keysInFlight?.promise === promise) keysInFlight = undefined;
  });
  keysInFlight = { url, promise };
  return promise;
}

const cachedKeys = (url: string) => (signingKeys?.url === url ? signingKeys : undefined);
const failedRecently = (url: string, now: number) => keysFailedAt?.url === url && now - keysFailedAt.at < KEYS_RETRY_MS;

/**
 * The keys to check with: the last set fetched, whatever its age; with none,
 * an empty set when the project's last answer listed no usable key (every
 * token is then refused, as for a project not on ES256), and undefined when
 * the keys could not be fetched at all.
 */
function knownSigningKeys(url: string): Map<string, CryptoKey> | undefined {
  const cached = cachedKeys(url);
  if (cached) return cached.keys;
  return keysFailedAt?.url === url && keysFailedAt.kind === "empty" ? new Map() : undefined;
}

/**
 * The cached keys while fresh; otherwise one fetch shared by every request
 * that waits for it, unless a fetch gave no usable key within KEYS_RETRY_MS.
 * Undefined: no keys to check with.
 */
async function currentSigningKeys(url: string): Promise<Map<string, CryptoKey> | undefined> {
  const now = Date.now();
  const cached = cachedKeys(url);
  if (cached && now - cached.fetchedAt < KEYS_TTL_MS) return cached.keys;
  if (!failedRecently(url, now)) await refreshSigningKeys(url);
  return knownSigningKeys(url);
}

/**
 * Whether a token naming a key id the set lacks may fetch the keys again:
 * only when the set is at least KEYS_RETRY_MS old and no fetch gave no
 * usable key within KEYS_RETRY_MS, so callers sending made-up key ids cause
 * at most one fetch per KEYS_RETRY_MS.
 */
function newKeyMayBePublished(url: string): boolean {
  const now = Date.now();
  const cached = cachedKeys(url);
  if (failedRecently(url, now)) return false;
  return !cached || now - cached.fetchedAt >= KEYS_RETRY_MS;
}

/**
 * Whether the token is signed with ES256 by one of the project's published
 * keys and, when it carries `exp`, has not expired. A key id the cached set
 * lacks fetches the keys again first when newKeyMayBePublished allows it.
 * `unavailable`: no keys could be fetched, so nothing is known about the
 * token.
 */
async function signatureCheck(token: string, url: string): Promise<"valid" | "invalid" | "unavailable"> {
  const parts = token.split(".");
  if (parts.length !== 3) return "invalid";
  let header: { alg?: unknown; kid?: unknown };
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    return "invalid";
  }
  if (typeof header !== "object" || header === null || header.alg !== "ES256" || typeof header.kid !== "string") return "invalid";
  const keys = await currentSigningKeys(url);
  if (!keys) return "unavailable";
  let key = keys.get(header.kid);
  if (!key) {
    // Look again in whatever set is current after the fetch, or after one
    // another request finished while this one waited.
    if (newKeyMayBePublished(url)) await refreshSigningKeys(url);
    key = knownSigningKeys(url)?.get(header.kid);
  }
  if (!key) return "invalid";
  const signature = Buffer.from(parts[2], "base64url");
  if (signature.length !== 64) return "invalid";
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, signed);
  return ok ? "valid" : "invalid";
}

/**
 * How long middleware waits for Supabase Auth's answer before refusing the
 * request as `auth_unavailable`, so a hung Auth does not hold every bearer
 * request until the platform's function limit.
 */
export const AUTH_TIMEOUT_MS = 5_000;

/** fetch, bounded by AUTH_TIMEOUT_MS on top of any signal the caller set. */
function boundedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const timeout = AbortSignal.timeout(AUTH_TIMEOUT_MS);
  return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
}

/**
 * True when Supabase Auth gave no answer about the token: it could not be
 * reached or timed out (auth-js reports both as AuthRetryableFetchError,
 * status 0), answered with a server error (502 to 504 also come as that
 * error, any other 5xx as an AuthApiError with its status) or a body that is
 * not its JSON (AuthUnknownError, no status), or asked to slow down (429).
 * Any other 4xx is Auth refusing the token.
 */
function authUnavailable(error: unknown): boolean {
  const status = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
  return typeof status !== "number" || status === 0 || status === 429 || status >= 500;
}

/**
 * Reads the caller from the token's claims (callerFromClaims), checks the
 * token's signature against the project's published keys (signatureCheck)
 * and its expiry, then asks Supabase Auth for the token's user. A token
 * whose claims MGM would refuse anyway, or that no key of the project
 * signed, or that has expired, is refused without the round trip; every
 * token that could be accepted is asked about. Auth answers only for a token whose signature,
 * expiry and session it accepts, so a revoked client (DELETE
 * /user/oauth/grants deletes its sessions) is refused on the next request,
 * and the claims of a token Auth accepted can be trusted, as auth-js trusts
 * them in getClaims().
 *
 * It asks `GET /user`, the one user endpoint Supabase Auth v2.198.0 still
 * answers for a client's token (marked there as a temporary exception).
 * When Auth stops answering it, it refuses the token with a 4xx, so every
 * bearer request fails here as `auth_refused` (401), closed: switch this
 * call, and the getUser() session checks on the clients createClient
 * (@/lib/supabase/server) builds, to `GET /oauth/userinfo` (ADR-008
 * decision 6).
 *
 * Every failure is closed. A refusal by Auth, a signature no published key
 * verifies, or an expired token is `auth_refused`; no answer about the
 * token (authUnavailable, or none within AUTH_TIMEOUT_MS), or no keys to
 * check its signature with, is `auth_unavailable`.
 *
 * The client stores no session and refreshes nothing.
 */
export async function verifyBearer(
  token: string,
  settings: { url: string; anonKey: string },
): Promise<BearerCheck> {
  const claims = claimsOfToken(token);
  const read = callerFromClaims(claims, "bearer");
  if (!read.ok) return read;
  if (read.caller.kind === "browser") return { ok: false, reason: "not_a_client" };
  // Only a token signed with one of the project's keys is worth asking Auth
  // about; the rest are refused here, without a call to Auth.
  const signature = await signatureCheck(token, settings.url);
  if (signature === "unavailable") return { ok: false, reason: "auth_unavailable" };
  if (signature === "invalid") return { ok: false, reason: "auth_refused" };
  const exp = claims?.exp;
  if (typeof exp === "number" && exp * 1000 <= Date.now()) return { ok: false, reason: "auth_refused" };
  const auth = createClient(settings.url, settings.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: boundedFetch },
  }).auth;
  let userId: string | undefined;
  try {
    const { data, error } = await auth.getUser(token);
    if (error) return { ok: false, reason: authUnavailable(error) ? "auth_unavailable" : "auth_refused" };
    userId = data.user?.id;
  } catch {
    // auth-js returns Auth's errors; a throw is something else going wrong
    // before an answer, not a refusal of the token.
    return { ok: false, reason: "auth_unavailable" };
  }
  if (!userId) return { ok: false, reason: "auth_refused" };
  if (claims?.sub !== userId) return { ok: false, reason: "malformed" };
  return { ok: true, caller: read.caller, userId };
}
