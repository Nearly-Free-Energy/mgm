import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { gateRoute } from "@/lib/runtime/gate";
import { reply, replyToDatabase } from "@/lib/site-checks/answers";
import { parseChecklist } from "@/lib/site-checks/checklist";
import { CHECKLIST_FILE } from "@/lib/site-checks/files";
import { INVALID_ID, NOT_FOUND, UNAUTHENTICATED, UNAVAILABLE } from "@/lib/site-checks/refusals";
import { UUID_RE } from "@/lib/site-checks/read";

/** A refusal of the file, at the file's field, as parseJsonBody refuses a JSON action's body. */
function fileRefused(error: string): NextResponse {
  return NextResponse.json({ error, code: "invalid_body", field: CHECKLIST_FILE.field }, { status: 400 });
}

/**
 * POST /api/checks/organizations/[id]/checklists — import one checklist
 * version from a JSON file, as `checks.import-checklist` (RFC #525, slice 1).
 *
 * Takes multipart/form-data with the file alone, in the field `file`
 * (CHECKLIST_FILE, ADR-006 decision 12): JSON of the shape
 * src/lib/site-checks/checklist.ts describes, at most 512 KiB. A file that
 * is not that shape answers 400 `invalid_body` with `field: "file"` and a
 * message naming the line at fault.
 *
 * Order: the id, the session (401), the organization under the caller's
 * own row-level security (404 for one they cannot see), the plugin gate
 * (409 `site_checks_disabled`, 503), and only then the body, so nobody
 * streams a file into a route that refuses them. fn_site_checks_import,
 * with the caller's own client, checks access and the plugin again, holds
 * every value to its bounds and is the only writer (20261221100000).
 *
 * Repeat "unsafe" in the catalog only because a first import makes rows:
 * a second send of the same file is refused (409
 * `site_checks_version_exists`) and writes nothing.
 *
 * Answer: 201 `{ version_id, checklist, version, lines, message }`.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id: orgId } = await params;
  if (!UUID_RE.test(orgId)) return reply(INVALID_ID("organization"));

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return reply(UNAUTHENTICATED);

  const { data: org, error } = await supabase.from("organizations").select("id").eq("id", orgId).maybeSingle<{ id: string }>();
  if (error) return reply(UNAVAILABLE);
  if (!org) return reply(NOT_FOUND("Organization"));

  const gate = await gateRoute(supabase, {
    plugin: "site-checks",
    target: { kind: "organization", id: orgId },
    method: "POST",
  });
  if (gate) return gate;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fileRefused("Send the checklist as multipart/form-data, in the field `file`.");
  }
  // CHECKLIST_FILE.field, written out: gui-surface.test.ts (check 2) reads the literal.
  const file = form.get("file");
  if (!file || typeof file === "string") return fileRefused("Choose a checklist file to import.");
  if (file.size === 0) return fileRefused("The file is empty.");
  if (file.size > CHECKLIST_FILE.maxBytes) return fileRefused("The file is larger than 512 KiB.");

  const parsed = parseChecklist(await file.text());
  if (!parsed.ok) return fileRefused(parsed.message);

  const imported = await supabase.rpc("fn_site_checks_import", { _org_id: orgId, _checklist: parsed.checklist });
  if (imported.error) return replyToDatabase(imported.error);

  const { name, version, lines } = parsed.checklist;
  return NextResponse.json(
    {
      version_id: imported.data as string,
      checklist: name,
      version,
      lines: lines.length,
      message: `Imported ${name}, version ${version}, with ${lines.length} line${lines.length === 1 ? "" : "s"}.`,
    },
    { status: 201 },
  );
}
