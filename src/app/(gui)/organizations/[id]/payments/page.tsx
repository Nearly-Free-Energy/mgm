import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { currentUserCanAccessOrg } from "@/lib/auth/access";
import { MerchantSettings } from "@/components/payments/merchant-settings";
import { keepTenantOnlyToTenantPages } from "@/lib/gui/host/server/tenant-pages";
import { onlinePaymentPluginsOff } from "@/lib/payments/online-payments-off";
export default async function PaymentSettings({ params }: { params: Promise<{ id: string }> }) {
 await keepTenantOnlyToTenantPages();
 const { id } = await params; const client = await createClient();
 if (!await currentUserCanAccessOrg(client, id)) notFound();
 const pluginsOff = await onlinePaymentPluginsOff(client, id);
 return <MerchantSettings orgId={id} pluginsOff={pluginsOff} />;
}
