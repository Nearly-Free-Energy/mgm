import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { currentUserIsSuperAdmin } from "@/lib/auth/access";
import {
  CREATE_ORGANIZATION_REFUSALS,
  CreateOrganizationBody,
} from "@/lib/organization-directory/schemas";
import { parseJsonBody } from "@/lib/validation/parse-body";

/**
 * POST /api/organizations — create a new organization (#76), as
 * `org.create-organization`, an action no organization holds (#324).
 *
 * Authorization:
 *   - super_admin only. Defense-in-depth: we check `currentUserIsSuperAdmin()`
 *     explicitly before the INSERT; RLS on the `organizations` table is the
 *     backstop. The explicit check gives us a clean 403 rather than a
 *     Postgres 42501 error.
 *
 * Validation: the body is CreateOrganizationBody
 * (src/lib/organization-directory/schemas.ts), refused with this route's
 * own answers (CREATE_ORGANIZATION_REFUSALS), so a body is checked before
 * the caller's role, as PATCH /api/organizations/[id] checks its body.
 *   - `name` required (422 with field='name').
 *   - `address_city` AND `address_country` required (Org-level invariant for
 *     URA invoicing — surfaced here even though the DB columns are nullable).
 *
 * Error contract: { error: string, field?: string }
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const parsed = await parseJsonBody(request, CreateOrganizationBody, { refusals: CREATE_ORGANIZATION_REFUSALS });
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const supabase = await createClient();

  // ── authz ───────────────────────────────────────────────────────────────
  if (!(await currentUserIsSuperAdmin(supabase))) {
    return NextResponse.json(
      { error: "Only super_admin users can create organizations." },
      { status: 403 }
    );
  }

  // The schema has trimmed the name, city and country, and refused them
  // blank.
  const row = {
    name: body.name,
    address_line1: readOptionalString(body.address_line1),
    address_line2: readOptionalString(body.address_line2),
    address_city: body.address_city,
    address_region: readOptionalString(body.address_region),
    address_country: body.address_country,
    address_postal_code: readOptionalString(body.address_postal_code),
  };

  const { data, error } = await supabase
    .from("organizations")
    .insert(row)
    .select("*")
    .single();

  if (error) {
    if (error.code === "42501" || error.message.includes("row-level security")) {
      return NextResponse.json(
        { error: "Not authorized to create organizations." },
        { status: 403 }
      );
    }
    return NextResponse.json(
      { error: `Failed to create organization: ${error.message}` },
      { status: 500 }
    );
  }

  revalidatePath("/organizations", "layout");

  return NextResponse.json({ organization: data }, { status: 201 });
}

function readOptionalString(v: string | null | undefined): string | null {
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  return trimmed ? trimmed : null;
}
