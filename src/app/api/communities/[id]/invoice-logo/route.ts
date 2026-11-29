import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { currentUserCanAccessOrg } from "@/lib/auth/access";
import { gateRoute } from "@/lib/runtime/gate";
import { INVOICE_LOGO_EXTENSIONS, INVOICE_LOGO_FILE, isInvoiceLogoType } from "@/lib/billing/invoice-logo";
import { invoiceConfigGuards } from "@/lib/billing/invoice-logo-guard";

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
 * Path schema: `{community.id}/{sha256 of the bytes}.{ext}`. Named by its
 * content, so an identical upload finds its object already stored and
 * stores nothing (repeat "safe", ADR-006 decision 11), and a different
 * image gets a different name. The bucket policies (00033) key on the first
 * folder only.
 *
 * Setting the logo (Aaron's decision on #310, 29 Nov): after storing the
 * image, the route writes its path into
 * `communities.invoice_config.branding.logo_storage_path`, with the caller's
 * own client, leaving every other key of invoice_config as it was. The
 * update is a compare-and-set on the invoice_config just read, section by
 * section within a URL budget (invoiceConfigGuards, which says what a
 * configuration too long to compare whole gives up), so a settings save
 * between the read and the write is not overwritten; on a conflict it reads
 * again, and after three it answers 409. When the path is
 * already the logo, it writes nothing. So the invoice settings page no
 * longer needs a save to make an uploaded image the logo, and the action
 * does the whole job from the host and the CLI.
 *
 * Answer: 200 `{ logo_storage_path, signed_thumbnail_url, message }`.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_FILE_SIZE_BYTES = INVOICE_LOGO_FILE.maxBytes; // 2 MB server-side cap.

const SIGNED_URL_TTL_SECONDS = 300; // 5 minutes for the thumbnail handoff.

/** Compare-and-set attempts before the route gives up with 409. */
const SET_ATTEMPTS = 3;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const NO_PERMISSION =
  "You do not have permission to upload a logo for this community.";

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
  if (!isInvoiceLogoType(mime)) {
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

  // (5) Build the storage path from the bytes: relative to the bucket, no
  // leading slash.
  const fileBytes = await file.arrayBuffer();
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", fileBytes)).toString("hex");
  const storagePath = `${community.id}/${digest}.${INVOICE_LOGO_EXTENSIONS[mime]}`;

  // (6) Service-role upload (bypasses RLS — the route IS the gate), unless
  // these bytes are already stored. An upload that fails because a send of
  // the same image stored it in the meantime counts as stored.
  const service = createServiceClient();
  const bucket = service.storage.from("invoice-logos");
  const stored = await bucket.exists(storagePath);
  if (!stored.data) {
    const uploadResult = await bucket.upload(storagePath, fileBytes, {
      contentType: mime,
      upsert: false,
    });
    if (uploadResult.error && !(await bucket.exists(storagePath)).data) {
      return NextResponse.json(
        { error: `Failed to upload logo: ${uploadResult.error.message}` },
        { status: 500 },
      );
    }
  }

  // (7) Make it the logo: compare-and-set on invoice_config, with the
  // caller's own client (RLS: user_can_access_org, as the settings save).
  let changed = false;
  let set = false;
  for (let attempt = 0; attempt < SET_ATTEMPTS && !set; attempt++) {
    const { data: row, error: readErr } = await supabase
      .from("communities")
      .select("invoice_config")
      .eq("id", communityId)
      .maybeSingle<{ invoice_config: unknown }>();
    if (readErr) {
      return NextResponse.json(
        { error: `Failed to read invoice settings: ${readErr.message}` },
        { status: 500 },
      );
    }
    if (!row) {
      return NextResponse.json({ error: "Community not found." }, { status: 404 });
    }
    const config = isRecord(row.invoice_config) ? row.invoice_config : {};
    const branding = isRecord(config.branding) ? config.branding : {};
    if (branding.logo_storage_path === storagePath) {
      set = true;
      break;
    }
    // Compared one section at a time, within a URL budget, not as one
    // filter on the whole document (invoiceConfigGuards says why).
    let update = supabase
      .from("communities")
      .update({
        invoice_config: { ...config, branding: { ...branding, logo_storage_path: storagePath } },
      })
      .eq("id", communityId);
    for (const guard of invoiceConfigGuards(row.invoice_config).guards) {
      update = guard.op === "eq" ? update.eq(guard.column, guard.value) : update.is(guard.column, null);
    }
    const { data: updated, error: updateErr } = await update.select("id");
    if (updateErr) {
      if (updateErr.code === "42501" || updateErr.message?.includes("row-level security")) {
        return NextResponse.json({ error: NO_PERMISSION }, { status: 403 });
      }
      return NextResponse.json(
        { error: `The image is stored, but setting it as the logo failed: ${updateErr.message}` },
        { status: 500 },
      );
    }
    if ((updated ?? []).length > 0) {
      set = true;
      changed = true;
    }
  }
  if (!set) {
    return NextResponse.json(
      { error: "The invoice settings changed while the logo was being set. Upload the image again." },
      { status: 409 },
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
