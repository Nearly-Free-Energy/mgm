/**
 * `mgm login`, `mgm whoami` and `mgm logout` (RFC #259 § 1 and § 4; ADR-008
 * decisions 3, 4 and 5). Each takes its outside world as `deps`, so tests
 * run it against stand-ins or a real installation, and returns what it
 * found; cli.ts prints it.
 */
import { decodePastedCode } from "../../../src/lib/auth/pasted-code.ts";
import { canonicalOrigin, clientFor, fetchDiscovery, installationOrigin } from "./discovery.ts";
import { CliError, Unreachable, messageOf } from "./errors.ts";
import { type Fetch, readRefusal, send } from "./http.ts";
import { CLI_CONTRACT, type Identity, appName, contractNote, whoIs } from "./identity.ts";
import { TokenRefused, authorizeAddress, challengeFor, claimsOf, exchangeCode, newState, newVerifier, refreshTokens } from "./oauth.ts";
import { REFRESH_MARGIN_MS, type SessionDeps, SignedOut, checkTokenFile, freshTokenFile } from "./session.ts";
import { type ClientKind, type Store, type TokenFile, assertSupportedPlatform, tokenFilePath } from "./store.ts";
import type { Input, Output } from "./act/terminal.ts";

export type Deps = SessionDeps & {
  fetch: Fetch;
  store: Store;
  platform: string;
  /** Asks the person for one line (written to stderr) and returns what they typed. */
  prompt: (question: string) => Promise<string>;
  /** Tries to open an address in the person's browser; true when it did. */
  openBrowser: (url: string) => Promise<boolean>;
  /** A progress line for the person, on stderr. */
  note: (line: string) => void;
  /**
   * Standard input and standard error, raw, which `mgm do` asks its
   * confirmation step on when terminalFor in act/terminal.ts says they are
   * an interactive terminal; absent, there is none.
   */
  stdio?: { stdin: Input; stderr: Output };
};

/** Who a command is signed in as, which every command reports. */
export type SignedIn = {
  installation: string;
  email: string | null;
  user_id: string;
  client_id: string;
  client_kind: string;
  token_file: string;
  contract: { cli: string; installation: string | null };
  /** Set when the two contracts differ. */
  contract_note: string | null;
};

/** The address a command was given: `--url`, else the installation `mgm login` last signed in to. */
async function typedInstallation(deps: Deps, url: string | undefined): Promise<string> {
  if (url !== undefined) return installationOrigin(url);
  const current = await deps.store.currentInstallation();
  if (current) return current;
  throw new CliError("no_installation", "No installation given. Run: mgm login --url <the address you open MGM at>", 2);
}

/**
 * The installation `--url` names, from the aliases login remembered, else as
 * typed, or the current one. Unlike installationFor it sends no request, for
 * `mgm open`, which reads nothing; an address that redirects and that login
 * was never given is left for the browser to follow.
 */
export async function knownInstallation(deps: Deps, url: string | undefined): Promise<string> {
  const typed = await typedInstallation(deps, url);
  if (url === undefined) return typed;
  return (await deps.store.aliasOf(typed)) ?? typed;
}

/**
 * The installation whose token file of `kind` `whoami`, `logout`, the read
 * commands (reads.ts) and `mgm mcp` (mcp.ts, the agent's) use, and that
 * file's path. Token files are named
 * after an installation's own origin (`mgm login` saves under the origin of
 * its code page), so `--url` given an address that redirects there is
 * resolved the way `mgm login` resolved it: from the aliases login
 * remembered, else, when there is no file for the address as typed, by
 * asking its discovery answer. When that cannot be asked, the address is
 * used as typed. With `discover: false` it is never asked, so nothing is
 * sent: `mgm mcp` finds its file from the aliases `mgm login --agent`
 * remembered, and with no file there says to sign in without a request.
 */
export async function installationFor(
  deps: Deps,
  url: string | undefined,
  kind: ClientKind = "operator",
  { discover = true }: { discover?: boolean } = {},
): Promise<{ installation: string; path: string }> {
  const typed = await typedInstallation(deps, url);
  const at = (installation: string) => ({ installation, path: tokenFilePath(deps.store.base, installation, kind) });
  if (url === undefined) return at(typed);
  const alias = await deps.store.aliasOf(typed);
  if (alias) return at(alias);
  const asTyped = at(typed);
  if (!discover || (await deps.store.readToken(asTyped.path))) return asTyped;
  let own: string;
  try {
    own = canonicalOrigin(await fetchDiscovery(deps.fetch, typed));
  } catch {
    return asTyped;
  }
  return own === typed ? asTyped : at(own);
}

function signedIn(file: TokenFile, path: string, identity: Identity): SignedIn {
  return {
    installation: file.installation,
    email: identity.email,
    user_id: identity.userId,
    client_id: file.client_id,
    client_kind: identity.kind,
    token_file: path,
    contract: { cli: CLI_CONTRACT, installation: identity.contract },
    contract_note: contractNote(identity.contract),
  };
}

/**
 * `mgm login --url <installation>`: reads the discovery answer, opens the
 * authorize address with PKCE (S256) and a fresh state, takes the pasted
 * `<state>.<code>`, refuses a state that is not its own, exchanges the code,
 * and saves the operator client's token file. Nothing is written before the
 * exchange succeeds.
 *
 * With `--agent` (`kind: "agent"`) it does the same as the installation's
 * agent client, the assistant bridge's own sign-in (#301), and saves the
 * agent token file beside the operator one; it neither reads nor replaces
 * the operator file. The bridge cannot sign in from `mgm mcp` itself: an
 * assistant runs that with its standard input and output for the protocol,
 * so there is no terminal to paste a code into.
 */
export async function login(deps: Deps, o: { url?: string; kind?: ClientKind }): Promise<SignedIn> {
  assertSupportedPlatform(deps.platform);
  const kind = o.kind ?? "operator";
  const typed = await typedInstallation(deps, o.url);
  const discovery = await fetchDiscovery(deps.fetch, typed);
  const installation = canonicalOrigin(discovery);
  const clientId = clientFor(discovery, installation, kind);
  if (installation !== typed) deps.note(`${typed} leads to ${installation}; signing in there.`);
  const path = tokenFilePath(deps.store.base, installation, kind);
  // A token file the store refuses is not replaced, before anything is asked.
  await replaceable(deps, path, kind, { note: true });

  const verifier = newVerifier();
  const state = newState();
  const address = authorizeAddress(discovery.authorize_url, {
    clientId,
    redirectUri: discovery.redirect_uri,
    state,
    challenge: challengeFor(verifier),
  });
  deps.note(`To sign in to ${installation}, open this address in a browser:`);
  deps.note("");
  deps.note(`  ${address}`);
  deps.note("");
  deps.note((await deps.openBrowser(address)) ? "Your browser should be showing it now." : "Open it on any device where you can sign in to MGM.");
  deps.note(
    `Approve the sign-in${kind === "agent" ? " of the assistant bridge" : ""} only if you ran ${kind === "agent" ? "mgm login --agent" : "mgm login"} yourself just now. The page then shows a sign-in code.`,
  );

  const pasted = decodePastedCode(await deps.prompt("Paste the sign-in code: "));
  if (!pasted) {
    throw new CliError("bad_code", "That is not a sign-in code. Nothing was saved. Run mgm login again and paste the whole code the page shows.");
  }
  if (pasted.state !== state) {
    throw new CliError(
      "wrong_state",
      "That code belongs to another sign-in, not the one this command started. Nothing was saved. Run mgm login again and paste the code from the page it opens.",
    );
  }

  let tokens;
  try {
    tokens = await exchangeCode(
      deps.fetch,
      { tokenUrl: discovery.token_url, anonKey: discovery.supabase_anon_key, clientId, redirectUri: discovery.redirect_uri },
      { code: pasted.code, verifier },
      deps.now,
    );
  } catch (error) {
    if (error instanceof TokenRefused) {
      throw new CliError(
        "code_refused",
        `The sign-in server refused the code (${error.message}). A code works once, for 10 minutes. Run mgm login again.`,
      );
    }
    throw error;
  }

  const claims = claimsOf(tokens.accessToken) ?? {};
  const file: TokenFile = {
    v: 1,
    installation,
    supabase_url: discovery.supabase_url,
    anon_key: discovery.supabase_anon_key,
    token_url: discovery.token_url,
    client_id: clientId,
    kind,
    access_token: tokens.accessToken,
    refresh_token: tokens.refreshToken,
    expires_at: tokens.expiresAt,
    user: { id: String(claims.sub ?? ""), email: typeof claims.email === "string" ? claims.email : null },
    saved_at: new Date(deps.now()).toISOString(),
  };

  // Who the new token is signed in as, to say so; the token's own claims
  // stand in when neither MGM nor Supabase Auth answers just now.
  let identity: Identity | null;
  try {
    identity = await whoIs(deps.fetch, file);
  } catch (error) {
    if (!(error instanceof Unreachable)) throw error;
    identity = { userId: file.user.id, email: file.user.email, kind: String(claims.mgm_client_kind ?? kind), contract: null, source: "auth" };
  }
  if (!identity) throw new CliError("code_refused", "The new sign-in was refused at once. Run mgm login again.");
  file.user = { id: identity.userId, email: identity.email };

  // The file this replaces, read and replaced under its lock, so no other
  // command refreshes with its refresh token from here on. A file the store
  // came to refuse meanwhile is left as it is, and the new session, whose
  // tokens are then in no file, is ended. Only then: an error after the
  // file was written leaves the new sign-in in its file, where the next
  // command uses it and mgm logout ends it, so it is not ended here.
  let previous: TokenFile | null;
  let saved = false;
  try {
    previous = await deps.store.withLock(
      path,
      async () => {
        // Said once, before the browser step, not again here.
        const old = await replaceable(deps, path, kind, { note: false });
        await deps.store.writeToken(path, file);
        saved = true;
        return old;
      },
      deps.lock,
    );
  } catch (error) {
    if (saved) throw error;
    const ending = await endSession(deps, file).catch((e: unknown): Ending => ({ session: "not_confirmed", why: messageOf(e) }));
    if (ending.session === "not_confirmed") {
      deps.note(
        `The new sign-in to ${installation} is in no file, and it could not be ended (${ending.why}), so it may still be live until it expires. Revoking ${appName(kind)} from Connected apps in MGM ends it.`,
      );
    }
    throw error;
  }
  // The bridge's sign-in does not move the command line's current
  // installation, which plain mgm places and mgm whoami use; mgm mcp is
  // given --url in an assistant's configuration (README).
  if (kind === "agent") await deps.store.rememberAlias(installation, typed);
  else await deps.store.setCurrentInstallation(installation, typed);
  if (previous) await endReplaced(deps, previous, installation);
  return signedIn(file, path, identity);
}

/**
 * The token file at `path` that a new `mgm login` may replace, or null when
 * there is none or it is not a token file at all (said in a note). A file
 * the store refuses as unsafe (others can read it, it is a symbolic link or
 * another user's, or a folder above it is refused) is not replaced: login
 * stops before it signs in, with the store's advice. Replacing it would
 * leave the session it holds live, with its refresh token possibly read by
 * others and in no file mgm could end it from; once the file is fixed, the
 * next `mgm login` reads it and ends that session (endReplaced).
 */
async function replaceable(deps: Deps, path: string, kind: ClientKind, o: { note: boolean }): Promise<TokenFile | null> {
  try {
    return await deps.store.readToken(path);
  } catch (error) {
    if (error instanceof CliError && error.code === "bad_token_file") {
      // The store's advice is the message's last sentence (store.ts,
      // readToken); only that is dropped, whatever the path or the file holds.
      if (o.note) {
        deps.note(
          `${error.message.replace(/ (?:Run mgm login again|Delete (?:it|the file) and run mgm login again)\.$/, "")} mgm login replaces it; if it held a sign-in, that session may still be live until it expires. Revoking ${appName(kind)} from Connected apps in MGM ends it, and this new sign-in too.`,
        );
      }
      return null;
    }
    if (error instanceof CliError && (error.code === "unsafe_file" || error.code === "unsafe_directory")) {
      throw new CliError(
        error.code,
        `${error.message} mgm login does not replace a token file it refuses, so nothing was signed in: once it is fixed, signing in again ends the session that file holds.`,
      );
    }
    throw error;
  }
}

/**
 * Ends the session a new `mgm login` replaced, best effort, and says what
 * happened to it: its tokens are no longer in any file, so nothing else will.
 */
async function endReplaced(deps: Deps, old: TokenFile, installation: string): Promise<void> {
  const whose = old.kind === "agent" ? "The assistant bridge's" : "This terminal's";
  const kept = `${whose} earlier sign-in to ${installation} was replaced and may still be live until it expires. Revoking ${appName(old.kind)} from Connected apps in MGM ends it, and this new sign-in too.`;
  // MGM's logout route refuses an agent client (AGENT_ROUTES in
  // src/lib/runtime/agent-routes.ts), so the bridge's earlier session is
  // not sent there. If the route comes to take agent clients, end it too.
  if (old.installation !== installation || old.kind === "agent") {
    deps.note(kept);
    return;
  }
  const outcome = await endSession(deps, old).catch((error: unknown): Ending => ({ session: "not_confirmed", why: messageOf(error) }));
  if (outcome.session === "ended") deps.note(`${whose} earlier sign-in to ${installation} is ended.`);
  else if (outcome.session === "not_confirmed") deps.note(kept);
}

/** `mgm whoami`'s answer: who one sign-in is, and every token file this mgm keeps for the installation. */
export type WhoAmI = SignedIn & {
  /** The operator's and the agent's token files, each null when there is none. */
  token_files: Record<ClientKind, string | null>;
};

/**
 * `mgm whoami`: the installation, the signed-in person, the client kind and
 * the token file, for the command line's sign-in, or with `--agent` for the
 * assistant bridge's (`mgm mcp`). Either way it names both token files when
 * they are there, so the person sees every sign-in this mgm keeps; the other
 * file is only named, never read.
 */
export async function whoami(deps: Deps, o: { url?: string; kind?: ClientKind }): Promise<WhoAmI> {
  assertSupportedPlatform(deps.platform);
  const kind = o.kind ?? "operator";
  const other: ClientKind = kind === "agent" ? "operator" : "agent";
  const { installation, path } = await installationFor(deps, o.url, kind);
  const otherPath = tokenFilePath(deps.store.base, installation, other);
  const otherPresent = await deps.store.exists(otherPath);
  let file: TokenFile;
  try {
    file = await freshTokenFile(deps, path, installation, kind);
  } catch (error) {
    if (error instanceof CliError && error.code === "not_signed_in" && otherPresent) {
      const named =
        other === "agent"
          ? `The assistant bridge's own sign-in is in ${otherPath}; mgm whoami --agent names it.`
          : `The command line's sign-in is in ${otherPath}; mgm whoami names it.`;
      throw new CliError(error.code, `${error.message} ${named}`, error.exitCode);
    }
    throw error;
  }
  const identity = await whoIs(deps.fetch, file);
  if (!identity) throw new SignedOut(installation, "the installation no longer accepts its token", kind);
  return {
    ...signedIn(file, path, identity),
    token_files: { operator: kind === "operator" ? path : otherPresent ? otherPath : null, agent: kind === "agent" ? path : otherPresent ? otherPath : null },
  };
}

export type LoggedOut = {
  installation: string;
  token_file: string;
  /**
   * `ended`: MGM ended the session. `already_ended`: it had ended before:
   * MGM refused the token (401) and Supabase Auth's token endpoint refused
   * its refresh token outright (endSession). `not_confirmed`: the session
   * may still be live until it is revoked or expires. `not_signed_in`: there was no file. `left_live`
   * (`--agent` only): the bridge's file was deleted and nothing was sent,
   * since MGM's logout route does not take an agent client's token.
   */
  session: "ended" | "already_ended" | "not_confirmed" | "not_signed_in" | "left_live";
  /** What to do next, when the session may still be live. */
  advice: string | null;
};

const REVOKE_ADVICE =
  "To end that session now, open MGM in a browser and revoke the MGM command line from Connected apps.";

const AGENT_REVOKE_ADVICE =
  "MGM does not end the assistant bridge's session from here: it stays live until it expires. To end it now, open MGM in a browser and revoke the MGM assistant bridge from Connected apps.";

type Ending = { session: "ended" | "already_ended" } | { session: "not_confirmed"; why: string };

/** What the token endpoint said of a refresh token: a new token, a definite refusal, or nothing definite. */
type Refreshed = { file: TokenFile } | { refused: string } | { unclear: string };

async function refreshOnce(deps: Deps, file: TokenFile): Promise<Refreshed> {
  try {
    const tokens = await refreshTokens(
      deps.fetch,
      { tokenUrl: file.token_url, anonKey: file.anon_key, clientId: file.client_id },
      file.refresh_token,
      deps.now,
    );
    return { file: { ...file, access_token: tokens.accessToken, refresh_token: tokens.refreshToken, expires_at: tokens.expiresAt } };
  } catch (error) {
    if (error instanceof TokenRefused) return { refused: error.message };
    if (error instanceof Unreachable || error instanceof CliError) return { unclear: error.message };
    throw error;
  }
}

/** MGM's answer to POST /api/auth/logout with `file`'s token: 204, 401, or anything else (with why). */
async function askLogout(deps: Deps, file: TokenFile): Promise<{ answer: "ended" | "refused" } | { answer: "other"; why: string }> {
  let res: Response;
  try {
    res = await send(deps.fetch, `${file.installation}/api/auth/logout`, {
      method: "POST",
      headers: { authorization: `Bearer ${file.access_token}`, accept: "application/json" },
    });
  } catch (error) {
    if (error instanceof Unreachable) return { answer: "other", why: `MGM could not end the session (${error.message}).` };
    throw error;
  }
  if (res.status === 204) return { answer: "ended" };
  const refusal = await readRefusal(res);
  if (res.status === 401) return { answer: "refused" };
  return { answer: "other", why: `MGM did not end the session (${res.status}${refusal.error ? `: ${refusal.error}` : ""}).` };
}

/**
 * Ends the session of `stored`'s token, whose tokens are in no file any
 * more (logout deleted it, or login replaced it under the file's lock), so
 * no other command can refresh with them and this may refresh with no lock.
 * The token is sent only to the installation and Supabase Auth the file
 * names (checked when it was read, Store.readToken).
 *
 * 1. A token with less than a minute left is refreshed first.
 * 2. MGM is asked to end the session (POST /api/auth/logout): 204 is
 *    `ended`.
 * 3. A 401 from MGM is `already_ended` only when Supabase Auth confirms it:
 *    its token endpoint refuses the refresh token outright (TokenRefused).
 *    MGM answers 401 for a token Auth refuses, but its route's own getUser()
 *    can also turn an Auth outage into a 401 (middleware answers 503
 *    auth_unavailable for one, src/lib/runtime/bearer.ts; if it stops, this
 *    still holds). So when the token was not refreshed in step 1, it is
 *    refreshed now: a refusal is `already_ended`, and a new token is sent to
 *    MGM once more.
 * 4. Anything else is `not_confirmed`: MGM unreachable or refusing in
 *    another way, Auth accepting the token MGM refused, or the token
 *    endpoint answering anything but 200 or a definite refusal.
 */
async function endSession(deps: Deps, stored: TokenFile): Promise<Ending> {
  let file = stored;
  let auth: Refreshed | null = null;
  if (file.expires_at - deps.now() <= REFRESH_MARGIN_MS) {
    auth = await refreshOnce(deps, file);
    if ("file" in auth) file = auth.file;
  }
  let mgm = await askLogout(deps, file);
  if (mgm.answer === "refused" && auth === null) {
    auth = await refreshOnce(deps, file);
    if ("file" in auth) {
      file = auth.file;
      mgm = await askLogout(deps, file);
    }
  }
  if (mgm.answer === "ended") return { session: "ended" };
  if (mgm.answer === "other") return { session: "not_confirmed", why: mgm.why };
  if (auth !== null && "refused" in auth) return { session: "already_ended" };
  if (auth !== null && "file" in auth) {
    return { session: "not_confirmed", why: "MGM did not accept the token, but Supabase Auth still accepts its refresh token, so the session was not ended." };
  }
  return {
    session: "not_confirmed",
    why: `MGM did not accept the token, and Supabase Auth gave no definite answer about its session${auth !== null && "unclear" in auth ? ` (${auth.unclear})` : ""}.`,
  };
}

/**
 * `mgm logout`: under the token file's lock, reads the file and deletes it,
 * sending nothing; then, with the lock released, ends the session of the
 * token it read (endSession). The lock is held for those file operations
 * only, never across a request, and once the file is gone no other command
 * can refresh with its tokens. The file is deleted whatever MGM answers;
 * the session counts as already ended only when MGM and Supabase Auth both
 * say so, and unless it is known to have ended, logout says to revoke the
 * app from Connected apps.
 *
 * With `--agent` it deletes the assistant bridge's file (agent.json) under
 * its lock and sends nothing: MGM's logout route refuses an agent client
 * (AGENT_ROUTES in src/lib/runtime/agent-routes.ts), so it says to revoke
 * the bridge from Connected apps instead. If the route comes to take agent
 * clients, end the bridge's session there too. Either way a file holding
 * the other kind's token, or naming another installation, is refused
 * before anything is sent (checkTokenFile).
 */
export async function logout(deps: Deps, o: { url?: string; kind?: ClientKind }): Promise<LoggedOut> {
  assertSupportedPlatform(deps.platform);
  const kind = o.kind ?? "operator";
  const { installation, path } = await installationFor(deps, o.url, kind);
  const answer = (session: LoggedOut["session"], advice: string | null = null): LoggedOut => ({
    installation,
    token_file: path,
    session,
    advice,
  });

  if (!(await deps.store.readToken(path))) return answer("not_signed_in");
  const stored = await deps.store.withLock(
    path,
    async () => {
      const current = await deps.store.readToken(path);
      if (!current) return null;
      checkTokenFile(current, path, installation, kind);
      await deps.store.remove(path);
      return current;
    },
    deps.lock,
  );
  if (!stored) return answer("not_signed_in");
  if (kind === "agent") return answer("left_live", AGENT_REVOKE_ADVICE);
  let ending: Ending;
  try {
    ending = await endSession(deps, stored);
  } catch (error) {
    throw new CliError("logout_failed", `${messageOf(error)} The token file was deleted. ${REVOKE_ADVICE}`);
  }
  return ending.session === "not_confirmed" ? answer("not_confirmed", `${ending.why} ${REVOKE_ADVICE}`) : answer(ending.session);
}
