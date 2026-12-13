/**
 * The one request `mgm do` makes that writes: the prepared action sent to
 * its own route, once. Nothing here sends it again (decision 9 on #259); a
 * caller that wants another round prepares again and asks the person again.
 *
 * What the answer means:
 *   - done: a 2xx, with or without a body (a 204 has none);
 *   - refused: a 4xx, or the plugin gate's `<plugin>_gate_unavailable` 503,
 *     which the gate answers before the route runs (its unavailable answer
 *     in src/lib/runtime/gate.ts; if that code changes, follow it);
 *   - not_sent: the connection was never made (refused, or the name did
 *     not resolve), or a 3xx: a redirect is a platform's, such as an old
 *     domain's, so the route never ran;
 *   - lost: anything else, after the request may have left: a timeout, a
 *     dropped connection, or a 5xx. A route can fail after it has written
 *     or sent something (a 500 after an email went), so a 5xx is never read
 *     as refused, even with a code.
 */
import type { Json, PreparedAction } from "../../../../src/lib/gui/contract.ts";
import type { Fetch } from "../http.ts";
import type { TokenFile } from "../store.ts";
import { isRecord } from "./prepared.ts";

/** A write gets longer than a read (REQUEST_TIMEOUT_MS): it may run a slow route, such as billing a period. */
export const WRITE_TIMEOUT_MS = 60_000;
/** The longest answer read from a write. */
const MAX_ANSWER_CHARS = 1_000_000;
/** Codes of a connection that was never made, so nothing reached the installation. */
const NEVER_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ERR_INVALID_URL"]);

export type Sent =
  | { kind: "done"; status: number; message?: string; href?: string; signals?: true }
  | { kind: "refused"; status: number; code: string | null; message: string; field?: string; plainText: boolean; retryAfter?: string }
  | { kind: "not_sent"; why: string }
  | { kind: "lost"; why: string };

/** The body sent: JSON, or a file in the field the action names. */
export type Payload = { json: Record<string, Json> } | { form: FormData };

function causeCode(error: unknown): string | null {
  const cause = error instanceof Error ? (error as Error & { cause?: unknown }).cause : undefined;
  if (typeof cause === "object" && cause !== null && typeof (cause as { code?: unknown }).code === "string") return (cause as { code: string }).code;
  return null;
}

const describe = (error: unknown) => (error instanceof Error ? (error.name === "TimeoutError" ? `no answer within ${WRITE_TIMEOUT_MS / 1000} seconds` : error.message) : String(error));

/** Reads a refusal's body: MGM's `{ error, code, field? }`, JSON without a code, or plain text. */
function refusal(status: number, text: string, retryAfter: string | null): Extract<Sent, { kind: "refused" }> {
  const after = retryAfter ? { retryAfter } : {};
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (isRecord(body)) {
    const said = [body.error, body.message].find((v): v is string => typeof v === "string" && v !== "");
    const code = typeof body.code === "string" && body.code !== "" ? body.code : null;
    const field = typeof body.field === "string" && body.field !== "" ? { field: body.field } : {};
    return { kind: "refused", status, code, message: (said ?? "").slice(0, 300), plainText: false, ...field, ...after };
  }
  return { kind: "refused", status, code: null, message: text.trim().slice(0, 300), plainText: true, ...after };
}

/**
 * Sends `payload` to the prepared action's route on the token file's
 * installation, with its access token, once. The address is built on the
 * installation and checked to stay there.
 */
export async function sendWrite(fetch: Fetch, file: TokenFile, prepared: PreparedAction, payload: Payload): Promise<Sent> {
  const url = new URL(prepared.path, file.installation);
  if (url.origin !== file.installation || url.pathname !== prepared.path) return { kind: "not_sent", why: `the route ${prepared.path} is not on ${file.installation}` };
  const headers: Record<string, string> = { authorization: `Bearer ${file.access_token}`, accept: "application/json" };
  let body: string | FormData;
  if ("json" in payload) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(payload.json);
  } else {
    // No content-type: fetch writes multipart/form-data with its boundary.
    body = payload.form;
  }
  let res: Response;
  try {
    res = await fetch(url.toString(), { method: prepared.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(WRITE_TIMEOUT_MS) });
  } catch (error) {
    const code = causeCode(error);
    if (code !== null && NEVER_CONNECTED.has(code)) return { kind: "not_sent", why: `${file.installation} could not be reached (${code})` };
    return { kind: "lost", why: describe(error) };
  }
  let text: string;
  try {
    text = await res.text();
  } catch (error) {
    // The status came back, but the body did not: a 2xx or 4xx still says what happened.
    if (res.status >= 500 || res.status < 200) return { kind: "lost", why: describe(error) };
    text = "";
  }
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    return { kind: "not_sent", why: `${file.installation} answered ${res.status}, a redirect${location ? ` to ${location.slice(0, 200)}` : ""}, so the route did not run` };
  }
  if (res.status >= 500) {
    const read = refusal(res.status, text, null);
    if (res.status === 503 && read.code !== null && /^[a-z0-9_]+_gate_unavailable$/.test(read.code)) return read;
    return { kind: "lost", why: `${file.installation} answered ${res.status}${read.message ? `: ${read.message}` : ""}` };
  }
  if (res.status >= 400) return refusal(res.status, text, res.headers.get("retry-after"));
  if (res.status < 200) return { kind: "lost", why: `${file.installation} answered ${res.status}` };
  // A 2xx: done, whatever the body. A 204 has none.
  let out: unknown = null;
  if (text.length > 0 && text.length <= MAX_ANSWER_CHARS) {
    try {
      out = JSON.parse(text);
    } catch {
      out = null;
    }
  }
  const fields = isRecord(out) ? out : {};
  return {
    kind: "done",
    status: res.status,
    ...(typeof fields.message === "string" ? { message: fields.message.slice(0, 300) } : {}),
    ...(typeof fields.href === "string" && fields.href.startsWith("/") && !fields.href.startsWith("//") && !fields.href.startsWith("/\\") ? { href: fields.href } : {}),
    ...(fields.signals === true ? { signals: true as const } : {}),
  };
}
