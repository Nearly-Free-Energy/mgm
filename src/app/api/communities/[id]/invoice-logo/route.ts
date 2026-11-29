import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { currentUserCanAccessOrg } from "@/lib/auth/access";
import { gateRoute } from "@/lib/runtime/gate";
import { INVOICE_LOGO_FILE } from "@/lib/billing/invoice-logo";

/**
 * POST /api/communities/[id]/invoice-logo — Upload an invoice-logo image (#204 / PDF2).
 *
 * Permission-FIRST execution order. We read the community row + verify the
 * caller can edit BEFORE reading the multipart body — this guards against an
 * unauthorised caller streaming a megabyte of bytes into our function. The
 * storage write goes via `createServiceClient()` (bypasses RLS), so this
 * route's permission gate IS the only authorisation barrier; the
 * `storage.objects` RLS policies in 00033 are defense-in-depth for the
 * operator-preview SELECT path.
 *
 * SVG XSS scope-out (#204 R5): SVGs are accepted, NOT sanitised. They are
 * rasterised by `@react-pdf/renderer` (no script execution) and previewed via
 * the operator's authenticated browser session. **Implementer constraint:
 * never wire a public, unauthenticated endpoint that returns the raw bytes
 * from `invoice-logos`** — that's the only place XSS would reactivate.
 *
 * Server-side defense-in-depth on size: 2 MB cap (UI also enforces 2 MB;
 * bucket caps at 2 MiB via the 00035 migration). Client + server + bucket
 * are equal — defense-in-depth. The field, types and cap are
 * INVOICE_LOGO_FILE's, which the billing.upload-invoice-logo action also
 * declares, so the GUI host checks the same before it sends.
 *
 * Path schema: `{community.id}/{Date.now()}-{crypto.randomUUID()}.{ext}`.
 * `crypto.randomUUID()` is cryptographically random; collision is effectively
 * impossible. `Date.now()` keeps file lists chronologically ordered when
 * listed by the operator UI.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_FILE_SIZE_BYTES = INVOICE_LOGO_FILE.maxBytes; // 2 MB server-side cap.

const ALLOWED_MIME = new Set<string>(INVOICE_LOGO_FILE.accept);

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/svg+xml": "svg",
};

const SIGNED_URL_TTL_SECONDS = 300; // 5 minutes for the thumbnail handoff.

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id: communityId } = await params;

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
      {
        error:
          "You do not have permission to upload a logo for this community.",
      },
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
      { error: "Invalid multipart form body." },
      { status: 400 },
    );
  }

  // INVOICE_LOGO_FILE.field, written out: gui-surface.test.ts (check 2)
  // reads the literal to hold the action's declared field to this route.
  const file = formData.get("file");
  if (!file || typeof file === "string") {
    return NextResponse.json(
      { error: "Missing `file` field in multipart form." },
      { status: 400 },
    );
  }

  // file is a Web `File` instance.
  const mime = file.type;
  if (!ALLOWED_MIME.has(mime)) {
    return NextResponse.json(
      {
        error:
          "Unsupported file type. Allowed: image/png, image/jpeg, image/svg+xml.",
      },
      { status: 400 },
    );
  }

  if (file.size > MAX_FILE_SIZE_BYTES) {
    return NextResponse.json(
      { error: "File too large. Maximum size is 2 MB." },
      { status: 400 },
    );
  }

  // (5) Build the storage path: relative to the bucket, no leading slash.
  const ext = EXT_BY_MIME[mime] ?? "bin";
  const storagePath = `${community.id}/${Date.now()}-${crypto.randomUUID()}.${ext}`;

  // (6) Service-role upload (bypasses RLS — the route IS the gate).
  const service = createServiceClient();
  const fileBytes = await file.arrayBuffer();

  const uploadResult = await service.storage
    .from("invoice-logos")
    .upload(storagePath, fileBytes, {
      contentType: mime,
      upsert: false,
    });

  if (uploadResult.error) {
    return NextResponse.json(
      {
        error: `Failed to upload logo: ${uploadResult.error.message}`,
      },
      { status: 500 },
    );
  }

  // (7) Generate a 5-minute signed URL so the form can swap the thumbnail
  // immediately without a second round-trip.
  const signedResult = await service.storage
    .from("invoice-logos")
    .createSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS);

  const signedThumbnailUrl = signedResult.data?.signedUrl ?? "";

  // `message` is for a sender that keeps only it, such as the GUI host's
  // invoke (src/lib/gui/host/client/invoke.ts), which drops the path: the
  // image is stored, but only a save of the invoice settings with this path
  // makes it the logo. If the host comes to carry the path on, revisit.
  return NextResponse.json(
    {
      logo_storage_path: storagePath,
      signed_thumbnail_url: signedThumbnailUrl,
      message:
        "The image is stored, but it is not the invoice logo yet. To set the logo, upload it in the community's invoice settings.",
    },
    { status: 200 },
  );
}
