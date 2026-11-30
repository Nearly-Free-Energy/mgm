"use client";

/**
 * The one request that writes: a prepared action sent to its own route.
 * Only the action host (./action-host.tsx) imports this module, and the kit
 * does not export it (write-path.test.ts), so a GUI cannot write except
 * through the host's form and confirmation.
 */
import type { ActionResult, Confirm, Confirmation, FileInput, Json } from "../../contract";
import type { PreparedAction } from "../server/prepare";
import { fileProblem } from "../shared/file-input";
import { isApiPath, isHref } from "../shared/href";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WRITE_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Only typed and ceremony routes read `confirmation`, so only they are sent it. */
export const sendsConfirmation = (level: Confirm) => level === "typed" || level === "ceremony";

/**
 * A failure in ActionResult's shape from a route's JSON: `{ error | message, code?, field? }`.
 * ./action-host.tsx prepares an action again on a 409 whose `code` the action
 * lists in `prepareAgainOn`; if this stops keeping `code`, revisit that.
 */
export function failureOf(status: number, body: unknown): ActionResult & { ok: false } {
  const json = body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const text = (key: string) => (typeof json[key] === "string" ? (json[key] as string) : undefined);
  return {
    type: "result",
    ok: false,
    status,
    code: text("code") ?? `http_${status}`,
    message: (text("error") ?? text("message") ?? "Request failed").slice(0, 300),
    ...(text("field") === undefined ? {} : { field: text("field") }),
  };
}

/**
 * The refusal of a file the route would refuse (fileProblem in
 * ../shared/file-input.ts), or null. It names the file's field, so the
 * kit's form shows it there.
 */
export function fileRefusal(declared: FileInput, file: Blob | null | undefined): (ActionResult & { ok: false }) | null {
  const problem = fileProblem(declared, file);
  return problem && { ...failureOf(0, { code: problem.code, error: problem.message }), field: declared.field };
}

/**
 * Sends the prepared action to its route. An action whose spec declares a
 * file goes as multipart/form-data with that file alone (ADR-006 decision
 * 12): registration gives such an action no form value, bound body field or
 * confirmation to send beside it (contribution-schema.ts). Any other action
 * goes as JSON, and a `file` passed for it is not sent.
 */
export async function invoke(
  prepared: PreparedAction,
  form: Json | null,
  options: { level: Confirm; confirmation?: Confirmation; proposal?: string; file?: Blob | null },
  fetch: (url: string, init: RequestInit) => Promise<Response>,
): Promise<ActionResult> {
  if (!WRITE_METHODS.has(prepared.method) || !isApiPath(prepared.path)) {
    return failureOf(0, { code: "gui_bad_action", error: "This action cannot be sent." });
  }
  const headers: Record<string, string> = {};
  let payload: string | FormData;
  const declared = prepared.spec.file;
  if (declared) {
    const refused = fileRefusal(declared, options.file);
    if (refused) return refused;
    payload = new FormData();
    payload.append(declared.field, options.file!);
    // No content-type: fetch writes multipart/form-data with its boundary.
  } else {
    const values = form !== null && typeof form === "object" && !Array.isArray(form) ? form : {};
    const body: Record<string, unknown> = { ...values, ...prepared.bound };
    delete body.confirmation;
    if (sendsConfirmation(options.level) && options.confirmation) body.confirmation = options.confirmation;
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  // Inert until a route reads it.
  if (options.proposal !== undefined && UUID_RE.test(options.proposal)) headers["x-mgm-proposal"] = options.proposal;

  let response: Response;
  try {
    response = await fetch(prepared.path, {
      method: prepared.method,
      headers,
      body: payload,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
  } catch {
    return failureOf(0, { code: "network", error: "The request could not be completed. Check your connection." });
  }
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) return failureOf(response.status, json);
  const out = json !== null && typeof json === "object" ? (json as Record<string, unknown>) : {};
  return {
    type: "result",
    ok: true,
    ...(typeof out.message === "string" ? { message: out.message.slice(0, 300) } : {}),
    ...(isHref(out.href) ? { href: out.href } : {}),
    // The route says the write may have changed what needs someone; the host fetches the signals again.
    ...(out.signals === true ? { signals: true as const } : {}),
  };
}
