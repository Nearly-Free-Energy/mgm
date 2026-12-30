import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { gateRoute } from "@/lib/runtime/gate";
import { reply, replyToDatabase } from "@/lib/site-checks/answers";
import { PHOTO_FILE, PHOTO_LINK_SECONDS, photoPath, photoTypeOf } from "@/lib/site-checks/files";
import { INVALID_ID, NOT_FOUND, UNAUTHENTICATED, UNAVAILABLE } from "@/lib/site-checks/refusals";
import { resultContext, SiteChecksReadError, UUID_RE } from "@/lib/site-checks/read";
import { stripMetadata } from "@/lib/site-checks/strip-metadata";

/** A refusal of the file, at the file's field, as parseJsonBody refuses a JSON action's body. */
function fileRefused(error: string): NextResponse {
  return NextResponse.json({ error, code: "invalid_body", field: PHOTO_FILE.field }, { status: 400 });
}

/**
 * POST /api/checks/results/[resultId]/photos — add a photo to one line of a
 * run, as `checks.add-photo` (RFC #525, slice 2; ADR-013 decision 7).
 *
 * Takes multipart/form-data with the image alone, in the field `file`
 * (PHOTO_FILE): JPEG, PNG or WebP, at most 3 MiB, read from its first
 * bytes, never from the type it is declared as. The run page shrinks a
 * photo to a longest side of 1600 px before it sends it
 * (src/lib/site-checks/shrink.ts), so a phone's photo is well below that.
 * Whatever sent it (the page, the API or `mgm do`), the route removes the
 * image's metadata before it stores it: EXIF with its GPS position, XMP,
 * comments and text chunks, keeping only a JPEG's orientation
 * (src/lib/site-checks/strip-metadata.ts, ADR-013 decision 7). An image
 * whose structure cannot be read is refused rather than stored as it came.
 *
 * Order: the id, the session (401), the result under the caller's own
 * row-level security (404), the plugin gate for its microgrid (409
 * `site_checks_disabled`, 503), and only then the body. The image is
 * stored in the private site-check-photos bucket with the caller's own
 * session, under the bucket's upload policy (staff of the organization the
 * first folder names, and the plugin on there, 20261221110000), so this
 * route holds no service role. fn_site_checks_add_photo then records it,
 * checking access, the plugin, that the run is in progress, the path and
 * that the object is stored. If that refuses, the route removes the object
 * it stored, under the bucket's policy that lets an uploader remove their
 * own object while no photo row names it.
 *
 * Repeat "unsafe": each send adds another photo.
 *
 * Answer: 201 `{ id, url, added_at, message }`, `url` a signed link that
 * lasts PHOTO_LINK_SECONDS.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ resultId: string }> },
): Promise<NextResponse> {
  const { resultId } = await params;
  if (!UUID_RE.test(resultId)) return reply(INVALID_ID("result"));

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return reply(UNAUTHENTICATED);

  let result: Awaited<ReturnType<typeof resultContext>>;
  try {
    result = await resultContext(supabase, resultId);
  } catch (e) {
    if (e instanceof SiteChecksReadError) return reply(UNAVAILABLE);
    throw e;
  }
  if (!result) return reply(NOT_FOUND("Result"));

  const gate = await gateRoute(supabase, {
    plugin: "site-checks",
    target: { kind: "microgrid", id: result.microgridId },
    method: "POST",
  });
  if (gate) return gate;

  // A declared length over the cap is refused before the body is read.
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > PHOTO_FILE.maxBytes + 64 * 1024) return fileRefused("The photo is larger than 3 MiB.");

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fileRefused("Send the photo as multipart/form-data, in the field `file`.");
  }
  // PHOTO_FILE.field, written out: gui-surface.test.ts (check 2) reads the literal.
  const file = form.get("file");
  if (!file || typeof file === "string") return fileRefused("Choose a photo to add.");
  if (file.size === 0) return fileRefused("The photo is empty.");
  if (file.size > PHOTO_FILE.maxBytes) return fileRefused("The photo is larger than 3 MiB.");
  const sent = new Uint8Array(await file.arrayBuffer());
  const type = photoTypeOf(sent);
  if (!type) return fileRefused("The photo must be a JPEG, PNG or WebP image.");
  const bytes = stripMetadata(sent, type);
  if (!bytes) return fileRefused("The photo could not be read. Send it again, or take it with the run page.");

  const photoId = randomUUID();
  const path = photoPath({ orgId: result.orgId, runId: result.runId, resultId, photoId, type });
  const stored = await supabase.storage.from("site-check-photos").upload(path, bytes, { contentType: type, upsert: false });
  if (stored.error) {
    // The bucket's upload policy refused (the plugin was turned off, or the
    // caller lost access, since the gate answered) or Storage failed.
    return reply({ status: 500, code: "site_checks_photo_not_stored", message: "The photo could not be stored. Try again." });
  }

  const recorded = await supabase.rpc("fn_site_checks_add_photo", {
    _result_id: resultId,
    _photo_id: photoId,
    _storage_path: path,
    _content_type: type,
    _bytes: bytes.byteLength,
  });
  if (recorded.error) {
    await supabase.storage.from("site-check-photos").remove([path]);
    return replyToDatabase(recorded.error);
  }

  const link = await supabase.storage.from("site-check-photos").createSignedUrl(path, PHOTO_LINK_SECONDS);
  const row = recorded.data as { id: string; added_at: string };
  return NextResponse.json(
    { id: row.id, url: link.data?.signedUrl ?? null, added_at: row.added_at, message: "Photo added." },
    { status: 201 },
  );
}
