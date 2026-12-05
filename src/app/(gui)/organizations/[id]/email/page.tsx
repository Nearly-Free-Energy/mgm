import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { currentUserCanAccessOrg } from "@/lib/auth/access";
import { SenderSettings } from "@/components/email/sender-settings";
import { keepTenantOnlyToTenantPages } from "@/lib/gui/host/server/tenant-pages";
import { PageTrail } from "@/lib/gui/host/client/view-boundary";
export default async function EmailSettings({ params }: { params: Promise<{ id: string }> }) {
 await keepTenantOnlyToTenantPages();
 const { id } = await params; const client = await createClient();
 if (!await currentUserCanAccessOrg(client, id)) notFound();
 // The shell's context path ends at the organization; this names the page after it (#238).
 return (
  <>
   <PageTrail crumbs={[{ label: "Email", href: `/organizations/${id}/email` }]} />
   <SenderSettings orgId={id} />
  </>
 );
}
