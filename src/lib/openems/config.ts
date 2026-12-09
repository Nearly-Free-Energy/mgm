import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { OpenEmsClientConfig } from "./index";
import { OpenEmsError } from "./errors";
import { currentUserCanAccessMicrogrid } from "@/lib/auth/access";

/**
 * How a configuration read may be bounded: `signal` gives up every database
 * read and the Keycloak token request it makes once it aborts, so a caller's
 * deadline covers the whole resolution, not only the backend's requests
 * (#456 review note 4: a present read's 10 second deadline,
 * src/lib/metering/openems-provider.ts, and the monitoring job's time bound).
 * An aborted database read answers as any failed read does here (an
 * OpenEmsError), and an aborted token request as OPENEMS_UNREACHABLE.
 */
export type ConfigReadOptions = { signal?: AbortSignal };

/** A query or RPC builder bounded by `signal`, when there is one. */
function withSignal<Q extends { abortSignal(signal: AbortSignal): Q }>(query: Q, signal: AbortSignal | undefined): Q {
  return signal ? query.abortSignal(signal) : query;
}

/**
 * Server-only helper that resolves a microgrid's saved OpenEMS backend
 * config into an `OpenEmsClientConfig` suitable for `createOpenEmsClient`.
 *
 * Return values:
 *   - `null` — the microgrid has no ems_type set (unconfigured). Callers
 *     should surface a 409 + "Configure OpenEMS Backend first" message.
 *   - `OpenEmsClientConfig` — ready to pass to `createOpenEmsClient`.
 *
 * Throws `OpenEmsError('OPENEMS_FORBIDDEN', 403)` if the caller is an
 * org_manager (not super_admin, not service_role) trying to decrypt a
 * cloud_aws secret — `fn_get_ems_secret` returned NULL for them.
 *
 * Authorization model (documented here so future callers don't rediscover it):
 *   - RLS on `microgrids` filters the row via `user_can_access_microgrid(id)`.
 *     Cross-org access surfaces as `row = null` → we return `null` and the
 *     caller translates to 404.
 *   - For cloud_aws, the decrypt runs on the service-role client via
 *     `getEmsSecretForMicrogrid` below, which re-establishes the RLS row read
 *     as the authorization step before any decrypt is reachable.
 *   - For direct_url, no secret retrieval is needed; org_managers are allowed
 *     to run Discover because nothing is redacted.
 */
export async function getMicrogridEmsConfig(
  supabase: SupabaseClient,
  microgridId: string,
  options: ConfigReadOptions = {}
): Promise<OpenEmsClientConfig | null> {
  const { signal } = options;
  const { data: mg, error } = await withSignal(
    supabase
      .from("microgrids")
      .select(
        "id, ems_type, ems_backend_url, ems_aws_region, ems_aws_access_key_id, ems_basic_auth_username"
      )
      .eq("id", microgridId),
    signal
  )
    .maybeSingle<{
      id: string;
      ems_type: "cloud_aws" | "direct_url" | null;
      ems_backend_url: string | null;
      ems_aws_region: string | null;
      ems_aws_access_key_id: string | null;
      ems_basic_auth_username: string | null;
    }>();

  if (error) {
    throw new OpenEmsError(
      `Failed to read microgrid config: ${error.message}`,
      "OPENEMS_INVALID_CONFIG",
      500,
      error
    );
  }

  if (!mg) return null; // RLS hid the row OR the microgrid does not exist.
  if (!mg.ems_type) return null; // Unconfigured.
  if (!mg.ems_backend_url) {
    // Defensive: CHECK constraint prevents this at the DB level, but a
    // partial write (someone bypassing the constraint) would surface here
    // as an invalid-config error rather than a runtime TypeScript crash.
    throw new OpenEmsError(
      "Microgrid config is missing ems_backend_url",
      "OPENEMS_INVALID_CONFIG",
      500
    );
  }

  if (mg.ems_type === "direct_url") {
    // Keycloak client-credentials (issue #4 follow-up) first: a live token
    // minted seconds ago always beats a manually pasted one that may have
    // expired silently. Acquisition failures are loud; stale tokens are not.
    const keycloak = await resolveKeycloakConfig(supabase, microgridId, options);
    if (keycloak) {
      const { obtainKeycloakToken } = await import("./keycloak");
      return {
        type: "direct_url",
        url: mg.ems_backend_url,
        token: await obtainKeycloakToken(keycloak, Date.now(), { signal }),
      };
    }

    // Issue #4: a stored Keycloak bearer token wins over Basic. There is no
    // plaintext "has token" signal (unlike the Basic username), so probe
    // presence with a cheap COUNT rather than selecting the ciphertext —
    // the value itself is only ever read through the decrypt getter below.
    const hasBearerToken = await hasEmsBearerToken(supabase, microgridId, options);
    if (hasBearerToken) {
      const token = await getEmsBearerTokenForMicrogrid(supabase, microgridId, options);
      if (token) {
        return { type: "direct_url", url: mg.ems_backend_url, token };
      }
      // Ciphertext vanished between the probe and the decrypt (concurrent
      // reconfigure): fall through to the Basic path below rather than
      // failing the whole resolution.
    }

    // #327. No username stored → unauthenticated backend, exactly as before,
    // and no decrypt is attempted. The username is the cheap plaintext signal
    // that credentials exist; reaching for the password when there is no user
    // would spend a service-role round-trip on every unauthenticated config.
    if (!mg.ems_basic_auth_username) {
      return { type: "direct_url", url: mg.ems_backend_url };
    }

    const password = await getEmsBasicAuthPasswordForMicrogrid(
      supabase,
      microgridId,
      options
    );

    return {
      type: "direct_url",
      url: mg.ems_backend_url,
      username: mg.ems_basic_auth_username,
      password,
    };
  }

  // cloud_aws
  if (!mg.ems_aws_region || !mg.ems_aws_access_key_id) {
    throw new OpenEmsError(
      "Microgrid config is missing AWS region or access key id",
      "OPENEMS_INVALID_CONFIG",
      500
    );
  }

  const secret = await getEmsSecretForMicrogrid(supabase, microgridId, options);

  if (!secret) {
    // The RLS row read above already succeeded, so the caller is authorized.
    // A null here means the authorization step inside
    // `getEmsSecretForMicrogrid` did not resolve the row (a concurrent
    // delete / permission change) or no ciphertext is stored for the row.
    // Both are non-retrievable states for this caller — surface as 403 so
    // callers keep their existing "forbidden" mapping.
    throw new OpenEmsError(
      "The stored secret access key for this Cloud (AWS) microgrid could not be retrieved. Re-enter the secret access key in Setup → OpenEMS Backend.",
      "OPENEMS_FORBIDDEN",
      403
    );
  }

  return {
    type: "cloud_aws",
    url: mg.ems_backend_url,
    region: mg.ems_aws_region,
    accessKeyId: mg.ems_aws_access_key_id,
    secretAccessKey: secret,
  };
}

/**
 * Decrypt a microgrid's stored EMS secret.
 *
 * ── The ordering here is load-bearing. Do not reorder. ───────────────────
 *
 * The decrypt runs on the **service-role** client. `fn_get_ems_secret`
 * short-circuits its own permission gate for `service_role`, so the function
 * contributes NO authorization on this path. The RLS row read in step 1 is
 * therefore the ONLY authorization, not a second layer:
 *
 *   1. Read the `microgrids` row on the caller's own (cookie-scoped, RLS-
 *      evaluated) client. This is the authorization step.
 *   2. Treat "no row" as TERMINAL — return before any decrypt is reachable.
 *      A cross-org caller is filtered by `user_can_access_microgrid` in RLS
 *      and exits here; the service-role client is never constructed.
 *   3. Only then decrypt on the service-role client.
 *
 * Written in the other order this becomes an ungated internal decrypt. Every
 * caller that needs the plaintext MUST go through this helper rather than
 * calling `fn_get_ems_secret` directly, so the invariant lives in one place.
 *
 * `authorizedClient` MUST be an RLS-evaluated client (`@/lib/supabase/server`).
 * Passing a service-role client makes step 1 a no-op — that is only correct
 * for callers that have already performed their own check for this
 * microgrid: the token-authenticated generation route, which verifies
 * `org_id` first; the tenant app's usage source
 * (src/lib/tenant-app/infrastructure/usage-source.ts), which builds its
 * provider on the service role only after composeTenantApp's authorizeTenant,
 * for the microgrid `fn_tenant_home` named, since a tenant's own client reads
 * no `microgrids` row; and Metering's site reader for Monitoring's scheduled
 * check (src/lib/metering/site-reader.ts), which runs with no person, behind
 * the scheduler's secret and a live lease, for the microgrids
 * fn_monitoring_due named for an organization with Monitoring on, and takes
 * no id from a request. A new caller of that kind needs the same reasoning.
 *
 * Returns the plaintext, or `null` when the caller is not authorized for the
 * row or no ciphertext is stored. Throws `OpenEmsError` on infrastructure
 * failure (read error / decrypt RPC error).
 */
export async function getEmsSecretForMicrogrid(
  authorizedClient: SupabaseClient,
  microgridId: string,
  options: ConfigReadOptions = {}
): Promise<string | null> {
  return authorizeThenDecrypt(
    authorizedClient,
    microgridId,
    "fn_get_ems_secret",
    "AWS secret",
    options
  );
}

/**
 * Decrypt a microgrid's stored HTTP Basic password (#327).
 *
 * Same contract, same ordering, same reasons as `getEmsSecretForMicrogrid`
 * above — they share one implementation precisely so the ordering cannot
 * drift between them. Read that docstring; it governs this function too.
 *
 * `fn_get_ems_basic_auth_password` is `service_role`-only (00054, following
 * 00049's treatment of `fn_get_ems_secret`), so there is no path that reaches
 * the plaintext on a user-session client.
 */
export async function getEmsBasicAuthPasswordForMicrogrid(
  authorizedClient: SupabaseClient,
  microgridId: string,
  options: ConfigReadOptions = {}
): Promise<string | null> {
  return authorizeThenDecrypt(
    authorizedClient,
    microgridId,
    "fn_get_ems_basic_auth_password",
    "OpenEMS password",
    options
  );
}

/**
 * Whether a Keycloak bearer token is stored for the microgrid (issue #4).
 *
 * Presence probe, not a value read: a COUNT on the ciphertext column answers
 * yes/no without the ciphertext (or its decrypt) entering this scope. Used
 * by `getMicrogridEmsConfig` to decide whether a decrypt round trip is
 * warranted — the bearer analogue of #327's username signal.
 */
export async function hasEmsBearerToken(
  authorizedClient: SupabaseClient,
  microgridId: string,
  options: ConfigReadOptions = {}
): Promise<boolean> {
  const { count, error } = await withSignal(
    authorizedClient
      .from("microgrids")
      .select("id", { count: "exact", head: true })
      .eq("id", microgridId)
      .not("ems_bearer_token_encrypted", "is", null),
    options.signal
  );
  if (error) {
    throw new OpenEmsError(
      `Failed to check for a stored bearer token: ${error.message}`,
      "OPENEMS_INVALID_CONFIG",
      500,
      error
    );
  }
  return (count ?? 0) > 0;
}

/**
 * Decrypt a microgrid's stored Keycloak bearer token (issue #4).
 *
 * Same contract, same ordering, same reasons as the two getters above —
 * it shares their implementation precisely so the ordering cannot drift
 * between them.
 *
 * `fn_get_ems_bearer_token` is `service_role`-only (00061, following 00049's
 * treatment of the older secrets), so there is no path that reaches the
 * plaintext on a user-session client.
 */
export async function getEmsBearerTokenForMicrogrid(
  authorizedClient: SupabaseClient,
  microgridId: string,
  options: ConfigReadOptions = {}
): Promise<string | null> {
  return authorizeThenDecrypt(
    authorizedClient,
    microgridId,
    "fn_get_ems_bearer_token",
    "OpenEMS bearer token",
    options
  );
}

/**
 * Decrypt a microgrid's stored Keycloak client secret (issue #4).
 *
 * Same contract, same ordering, same reasons as the getters above.
 *
 * `fn_get_ems_keycloak_client_secret` is `service_role`-only (00062), so
 * there is no path that reaches the plaintext on a user-session client.
 */
export async function getEmsKeycloakClientSecretForMicrogrid(
  authorizedClient: SupabaseClient,
  microgridId: string,
  options: ConfigReadOptions = {}
): Promise<string | null> {
  return authorizeThenDecrypt(
    authorizedClient,
    microgridId,
    "fn_get_ems_keycloak_client_secret",
    "Keycloak client secret",
    options
  );
}

/**
 * Resolve a complete stored Keycloak client triple, or null.
 *
 * All-or-nothing: a partially stored triple (missing URL, id, or secret)
 * is treated as unconfigured rather than half-configured, so a half-saved
 * form can never send the client secret to the wrong token endpoint.
 * The secret travels only through the sibling decrypt getter above.
 */
export async function resolveKeycloakConfig(
  authorizedClient: SupabaseClient,
  microgridId: string,
  options: ConfigReadOptions = {}
): Promise<{ tokenUrl: string; clientId: string; clientSecret: string } | null> {
  const { data: row, error } = await withSignal(
    authorizedClient
      .from("microgrids")
      .select("ems_keycloak_token_url, ems_keycloak_client_id")
      .eq("id", microgridId),
    options.signal
  )
    .maybeSingle<{
      ems_keycloak_token_url: string | null;
      ems_keycloak_client_id: string | null;
    }>();
  if (error || !row?.ems_keycloak_token_url || !row?.ems_keycloak_client_id) {
    return null;
  }
  const clientSecret = await getEmsKeycloakClientSecretForMicrogrid(
    authorizedClient,
    microgridId,
    options
  );
  if (!clientSecret) return null;
  return {
    tokenUrl: row.ems_keycloak_token_url,
    clientId: row.ems_keycloak_client_id,
    clientSecret,
  };
}

/**
 * The shared body of the two exported getters. Private on purpose.
 *
 * ── The ordering here is load-bearing. Do not reorder. ───────────────────
 *
 * Both decrypt RPCs run on the service-role client and short-circuit their
 * own permission gates for `service_role`, so neither contributes any
 * authorization on this path. The RLS row read in step 1 is the ONLY
 * authorization. Written in the other order this becomes an ungated internal
 * decrypt — which is why there is one implementation rather than one per
 * secret: a second copy is how the two stop agreeing.
 *
 * On a service-role `authorizedClient` step 1 authorizes nothing; see
 * `getEmsSecretForMicrogrid` for the three callers that pass one on purpose
 * (the generation route, the tenant app's usage source and Metering's site
 * reader for Monitoring's scheduled check) and why.
 */
async function authorizeThenDecrypt(
  authorizedClient: SupabaseClient,
  microgridId: string,
  rpc:
    | "fn_get_ems_secret"
    | "fn_get_ems_basic_auth_password"
    | "fn_get_ems_bearer_token"
    | "fn_get_ems_keycloak_client_secret",
  label: string,
  options: ConfigReadOptions = {}
): Promise<string | null> {
  // ── Step 1: authorization. RLS on `microgrids` decides visibility. ──────
  const { data: authorizedRow, error: authErr } = await withSignal(
    authorizedClient.from("microgrids").select("id").eq("id", microgridId),
    options.signal
  ).maybeSingle<{ id: string }>();

  if (authErr) {
    throw new OpenEmsError(
      `Failed to authorize secret access: ${authErr.message}`,
      "OPENEMS_INVALID_CONFIG",
      500,
      authErr
    );
  }

  // ── Step 2: TERMINAL. No row → no decrypt path is reachable. ───────────
  if (!authorizedRow) return null;

  // ── Step 3: decrypt only. ──────────────────────────────────────────────
  //
  // Imported lazily so that SUPABASE_SERVICE_ROLE_KEY is only a hard
  // requirement for surfaces that actually decrypt: the factory throws when
  // called without the key, and an eager import would make every page that
  // merely *reads* EMS config fail at request time without it.
  const { createServiceClient } = await import("@/lib/supabase/service");
  const { data: secret, error: secretErr } = await withSignal(
    createServiceClient().rpc(rpc, { _microgrid_id: microgridId }),
    options.signal
  );

  if (secretErr) {
    throw new OpenEmsError(
      `Failed to retrieve ${label}: ${secretErr.message}`,
      "OPENEMS_INVALID_CONFIG",
      500,
      secretErr
    );
  }

  return typeof secret === "string" && secret.length > 0 ? secret : null;
}

/**
 * Save a microgrid's OpenEMS connection settings, saved credentials included.
 *
 * Only the service role writes the encrypted credential columns (migration
 * 20261110142706), so the UPDATE runs on the service client. The service
 * client bypasses RLS and the guard trigger's access check, which makes the
 * `currentUserCanAccessMicrogrid` call below, on the caller's own session,
 * the only authorization for the write. It must stay ahead of the write, for
 * the same reason the RLS read stays ahead of the decrypt in
 * `authorizeThenDecrypt`.
 *
 * A caller who fails the check gets a `42501` error and nothing is written,
 * matching what the guard trigger answered when this write ran on the
 * caller's client.
 */
export async function saveEmsConfigForMicrogrid(
  authorizedClient: SupabaseClient,
  microgridId: string,
  payload: Record<string, unknown>
): Promise<{ error: { code?: string; message: string } | null }> {
  if (!(await currentUserCanAccessMicrogrid(authorizedClient, microgridId))) {
    return {
      error: {
        code: "42501",
        message:
          "You do not have permission to configure the OpenEMS connection for this microgrid.",
      },
    };
  }

  const { createServiceClient } = await import("@/lib/supabase/service");
  const { error } = await createServiceClient()
    .from("microgrids")
    .update(payload)
    .eq("id", microgridId);
  return { error: error ? { code: error.code, message: error.message } : null };
}
