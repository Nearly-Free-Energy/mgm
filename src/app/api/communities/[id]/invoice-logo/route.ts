import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { currentUserCanAccessOrg } from "@/lib/auth/access";
import { gateRoute } from "@/lib/runtime/gate";
import { INVOICE_LOGO_EXTENSIONS, INVOICE_LOGO_FILE, invoiceLogoTypeOf } from "@/lib/billing/invoice-logo";
import { isCrossSiteRequest } from "@/lib/security/cross-site";

/**
 * POST /api/communities/[id]/invoice-logo — Upload an invoice-logo image and
 * make it the community's invoice logo (#204 / PDF2; #310).
 *
 * Permission-FIRST execution order. We read the community row + verify the
 * caller can edit BEFORE reading the multipart body — this guards against an
 * unauthorised caller streaming a megabyte of bytes into our function. The
 * storage write goes via `createServiceClient()` (bypasses RLS), so this
 * route's permission gate IS the only authorisation barrier; the
 * `storage.objects` RLS policies in 00033 are defense-in-depth for the
 * operator-preview SELECT path.
 *
 * Type: PNG or JPEG, read from the file's first bytes (invoiceLogoTypeOf),
 * never from the type the sender declares; the object is stored with the
 * extension and content type of what was read. SVG is not taken (#310):
 * objects stored as SVG before stay, and their invoices render as before.
 *
 * Server-side defense-in-depth on size: 2 MB cap (UI also enforces 2 MB;
 * bucket caps at 2 MiB via the 00035 migration). Client + server + bucket
 * are equal — defense-in-depth. The field, types and cap are
 * INVOICE_LOGO_FILE's, which the billing.upload-invoice-logo action also
 * declares, so the GUI host checks the same before it sends.
 *
 * A refusal of the file answers 400 with `code: "invalid_body"` and
 * `field: "file"`, as parseJsonBody refuses a JSON action's body, so the GUI
 * host shows it at the file picker.
 *
 * Sent from another site: refused with 403 `cross_site_request` before
 * anything is read (isCrossSiteRequest). A multipart body, unlike JSON with
 * its content type, needs no CORS preflight, so a page elsewhere could post
 * this form; the session cookie's SameSite=Lax keeps it off a request from
 * another site, but not from another subdomain of the same site.
 *
 * Path schema: `{community.id}/{sha256 of the bytes}.{ext}`. Named by its
 * content, so an identical upload finds its object already stored and
 * stores nothing (repeat "safe", ADR-006 decision 11), and a different
 * image gets a different name. The bucket policies (00033) key on the first
 * folder only.
 *
 * Setting the logo (Aaron's decision on #310, 29 Nov): after storing the
 * image, the route makes its path
 * `communities.invoice_config.branding.logo_storage_path` through
 * `fn_set_invoice_logo` (migration 20261129120000), with the caller's own
 * client. The function is SECURITY INVOKER, so the caller's row-level
 * security on communities decides, and it changes that one key in a single
 * UPDATE built from the row it locks, so a settings save made at the same
 * time is never overwritten and every other key of invoice_config stays as
 * it was. It answers false and writes nothing when the path is already the
 * logo. So the invoice settings page no longer needs a save to make an
 * uploaded image the logo, and the action does the whole job from the host
 * and the CLI.
 *
 * Answer: 200 `{ logo_storage_path, signed_thumbnail_url, message }`.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_FILE_SIZE_BYTES = INVOICE_LOGO_FILE.maxBytes; // 2 MB server-side cap.

const SIGNED_URL_TTL_SECONDS = 300; // 5 minutes for the thumbnail handoff.

const NO_PERMISSION =
  "You do not have permission to upload a logo for this community.";

/** A refusal of the file, at the file's field (see the comment above). */
function fileRefused(error: string): NextResponse {
  return NextResponse.json({ error, code: "invalid_body", field: INVOICE_LOGO_FILE.field }, { status: 400 });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id: communityId } = await params;

  // (0) Only this site's own pages, or a client that is not a browser.
  if (isCrossSiteRequest(request)) {
    return NextResponse.json(
      { error: "Upload the logo from MGM's own pages.", code: "cross_site_request" },
      { status: 403 },
    );
  }

  // (1) UUID parse.
  if (!UUID_RE.test(communityId)) {
    return NextResponse.json(
      { error: "Invalid community id — expected UUID." },
      { status: 400 },
    );
  }

  const supabase = await createClient();

  // (2) Row read — RLS-hidden / missing → 404. Don't leak existence via 403.
  const { data: community, error: commErr } = await supabase
    .from("communities")
    .select("id, org_id")
    .eq("id", communityId)
    .maybeSingle<{ id: string; org_id: string }>();

  if (commErr) {
    return NextResponse.json(
      { error: `Failed to read community: ${commErr.message}` },
      { status: 500 },
    );
  }
  if (!community) {
    return NextResponse.json(
      { error: "Community not found." },
      { status: 404 },
    );
  }

  // (3) Permission BEFORE body read.
  if (!(await currentUserCanAccessOrg(supabase, community.org_id))) {
    return NextResponse.json(
      { error: NO_PERMISSION },
      { status: 403 },
    );
  }

  // Invoice branding is part of the billing plugin. Check the organization
  // state before accepting a potentially large multipart body or using the
  // service-role storage client.
  const billingGate = await gateRoute(supabase, {
    plugin: "billing",
    target: { kind: "community", id: communityId },
    method: "POST",
  });
  if (billingGate) return billingGate;

  // (4) Multipart body parse — Next.js 15 native FormData.
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Invalid multipart form body.", code: "invalid_body" },
      { status: 400 },
    );
  }

  // INVOICE_LOGO_FILE.field, written out: gui-surface.test.ts (check 2)
  // reads the literal to hold the action's declared field to this route.
  const file = formData.get("file");
  if (!file || typeof file === "string") {
    return fileRefused("Choose an image to upload, in the multipart field `file`.");
  }

  if (file.size > MAX_FILE_SIZE_BYTES) {
    return fileRefused("The image is too large. The largest accepted is 2 MB.");
  }

  // (5) The type from the bytes, never from the declared file.type; the
  // storage path from the bytes too: relative to the bucket, no leading
  // slash.
  const fileBytes = new Uint8Array(await file.arrayBuffer());
  const type = invoiceLogoTypeOf(fileBytes);
  if (!type) {
    return fileRefused("The file is not a PNG or JPEG image.");
  }
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", fileBytes)).toString("hex");
  const storagePath = `${community.id}/${digest}.${INVOICE_LOGO_EXTENSIONS[type]}`;

  // (6) Service-role upload (bypasses RLS — the route IS the gate), unless
  // these bytes are already stored. An upload that fails because a send of
  // the same image stored it in the meantime counts as stored.
  const service = createServiceClient();
  const bucket = service.storage.from("invoice-logos");
  const stored = await bucket.exists(storagePath);
  if (!stored.data) {
    const uploadResult = await bucket.upload(storagePath, fileBytes, {
      contentType: type,
      upsert: false,
    });
    if (uploadResult.error && !(await bucket.exists(storagePath)).data) {
      return NextResponse.json(
        { error: `Failed to upload logo: ${uploadResult.error.message}` },
        { status: 500 },
      );
    }
  }

  // (7) Make it the logo, with the caller's own client (RLS:
  // user_can_access_org, as the settings save). One UPDATE in the database
  // changes that key alone (fn_set_invoice_logo says how).
  const { data: changed, error: setErr } = await supabase.rpc("fn_set_invoice_logo", {
    _community_id: communityId,
    _path: storagePath,
  });
  if (setErr) {
    if (setErr.code === "42501" || setErr.message?.includes("row-level security")) {
      return NextResponse.json({ error: NO_PERMISSION }, { status: 403 });
    }
    return NextResponse.json(
      { error: `The image is stored, but setting it as the logo failed: ${setErr.message}` },
      { status: 500 },
    );
  }
  // Bust the layout cache so the community's pages show the new logo, as the
  // settings save does.
  if (changed) revalidatePath(`/communities/${communityId}`, "layout");

  // (8) Generate a 5-minute signed URL so the form can swap the thumbnail
  // immediately without a second round-trip.
  const signedResult = await bucket.createSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS);
  const signedThumbnailUrl = signedResult.data?.signedUrl ?? "";

  // `message` is what the GUI host shows after a send (invoke in
  // src/lib/gui/host/client/invoke.ts keeps only a success's message).
  return NextResponse.json(
    {
      logo_storage_path: storagePath,
      signed_thumbnail_url: signedThumbnailUrl,
      message: changed ? "The invoice logo is set." : "This image is already the invoice logo.",
    },
    { status: 200 },
  );
}
