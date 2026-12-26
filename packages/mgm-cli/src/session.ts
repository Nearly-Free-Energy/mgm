/**
 * A usable access token from a token file, refreshed when it is about to
 * expire, without ever refreshing twice with one refresh token.
 */
import { CliError, messageOf } from "./errors.ts";
import type { Fetch } from "./http.ts";
import type { LockOptions } from "./lock.ts";
import { TokenRefused, refreshTokens } from "./oauth.ts";
import type { ClientKind, Store, TokenFile } from "./store.ts";

/** A token with less than this left is refreshed first. */
export const REFRESH_MARGIN_MS = 60_000;

export type SessionDeps = { fetch: Fetch; store: Store; now: () => number; lock?: LockOptions };

/**
 * The command that signs in again as `kind`: `mgm login` for the command
 * line, `mgm login --agent` for the assistant bridge's own sign-in.
 */
export function loginCommand(installation: string, kind: ClientKind = "operator"): string {
  return `mgm login${kind === "agent" ? " --agent" : ""} --url ${installation}`;
}

/** Whose sign-in a message is about. */
function whose(kind: ClientKind): string {
  return kind === "agent" ? "The assistant bridge's sign-in" : "Your sign-in";
}

/** The sign-in has ended (refused on refresh, or the token refused): the person runs `mgm login` again. */
export class SignedOut extends CliError {
  readonly installation: string;

  /** `why` may be the sign-in server's own words (TokenRefused). */
  constructor(installation: string, why: string, kind: ClientKind = "operator") {
    super("signed_out", `${whose(kind)} to ${installation} has ended (${why}). Run: ${loginCommand(installation, kind)}`);
    this.installation = installation;
  }
}

export function notSignedIn(installation: string, kind: ClientKind = "operator"): CliError {
  if (kind === "agent") {
    return new CliError(
      "not_signed_in",
      `The assistant bridge is not signed in to ${installation}. It signs in on its own, apart from the command line: run ${loginCommand(installation, kind)} in a terminal.`,
    );
  }
  return new CliError("not_signed_in", `You are not signed in to ${installation}. Run: ${loginCommand(installation, kind)}`);
}

/**
 * Refuses, before its token is sent anywhere, a file that names another
 * installation than the one `installation` it was found for, or that holds
 * another kind's token, such as an operator token copied into agent.json:
 * the assistant bridge never uses the command line's token, nor the command
 * line the bridge's. Its addresses were checked when it was read
 * (Store.readToken).
 */
export function checkTokenFile(file: TokenFile, path: string, installation: string, kind: ClientKind): void {
  if (file.installation !== installation) {
    throw new CliError(
      "bad_token_file",
      `${path} holds a sign-in to ${file.installation}, not ${installation}, so mgm will not send its token. Delete the file and run: ${loginCommand(installation, kind)}`,
    );
  }
  if (file.kind !== kind) {
    throw new CliError(
      "bad_token_file",
      `${path} holds a sign-in of the ${file.kind} kind, not ${kind}, so mgm will not send its token. Delete the file and run: ${loginCommand(file.installation, kind)}`,
    );
  }
}

function fresh(file: TokenFile, now: number): boolean {
  return file.expires_at - now > REFRESH_MARGIN_MS;
}

/**
 * `current` with an access token good for at least a minute, refreshing and
 * saving it at `path` when it is not. The caller holds the file's lock and
 * read `current` under it.
 *
 * A definite refusal from the token endpoint (the app was revoked or the
 * session ended) throws SignedOut; no answer, or any other answer, throws
 * Unreachable. If the refresh worked but the file could not be written, the
 * file still holds the parent of the new refresh token. Supabase Auth
 * accepts the parent of the active refresh token again (v1 answers it with
 * the active one; v2 allows reuse one rotation behind), so the next command
 * may get the sign-in back, and the error says no more than that: no test
 * here asks a real Supabase Auth. If Auth refuses it, `mgm login` is the
 * way back, which the error names.
 */
export async function refreshedUnderLock(deps: SessionDeps, path: string, current: TokenFile): Promise<TokenFile> {
  if (fresh(current, deps.now())) return current;
  let tokens;
  try {
    tokens = await refreshTokens(
      deps.fetch,
      { tokenUrl: current.token_url, anonKey: current.anon_key, clientId: current.client_id },
      current.refresh_token,
      deps.now,
    );
  } catch (error) {
    if (error instanceof TokenRefused) throw new SignedOut(current.installation, error.message, current.kind);
    throw error;
  }
  const next: TokenFile = {
    ...current,
    access_token: tokens.accessToken,
    refresh_token: tokens.refreshToken,
    expires_at: tokens.expiresAt,
    saved_at: new Date(deps.now()).toISOString(),
  };
  try {
    await deps.store.writeToken(path, next);
  } catch (error) {
    throw new CliError(
      "refresh_not_saved",
      `mgm refreshed ${current.kind === "agent" ? "the assistant bridge's" : "your"} sign-in but could not save it (${messageOf(error)}). The next mgm command may get the sign-in back; if it says the sign-in has ended, run: ${loginCommand(current.installation, current.kind)}`,
    );
  }
  return next;
}

/**
 * The token file at `path`, for `installation`, with an access token good
 * for at least a minute.
 *
 * 1. A token with time left is used as it is, with no lock.
 * 2. Otherwise the command takes the file's lock and reads the file again.
 *    If another command refreshed meanwhile (the refresh token changed, or
 *    the token now has time left), that one is used.
 * 3. Otherwise it refreshes, writes the new tokens, and releases the lock.
 */
export async function freshTokenFile(
  deps: SessionDeps,
  path: string,
  installation: string,
  kind: ClientKind = "operator",
): Promise<TokenFile> {
  const first = await deps.store.readToken(path);
  if (!first) throw notSignedIn(installation, kind);
  checkTokenFile(first, path, installation, kind);
  if (fresh(first, deps.now())) return first;

  return deps.store.withLock(
    path,
    async () => {
      const current = await deps.store.readToken(path);
      if (!current) throw notSignedIn(installation, kind);
      checkTokenFile(current, path, installation, kind);
      if (current.refresh_token !== first.refresh_token) return current;
      return refreshedUnderLock(deps, path, current);
    },
    deps.lock,
  );
}
