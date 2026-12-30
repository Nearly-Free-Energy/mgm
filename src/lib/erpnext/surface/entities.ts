import "server-only";

/**
 * The plugin's own entity kind, `erpnext.posting`: the host resolves a
 * posting to its organization through this, to prepare and offer the retry
 * action, whose path names the posting. Read with the person's own client
 * under the postings' staff read policy, so a posting the caller cannot
 * see, or an id that is not one, resolves to nothing.
 */
import type { InstallationRequest } from "@/lib/gui/surface";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function postingOrganization(req: InstallationRequest, postingId: string): Promise<string | null> {
  if (!UUID_RE.test(postingId)) return null;
  const { data, error } = await req.supabase
    .from("erpnext_postings")
    .select("org_id")
    .eq("id", postingId)
    .maybeSingle<{ org_id: string }>();
  if (error) throw new Error("erpnext: the posting could not be read");
  return data?.org_id ?? null;
}
