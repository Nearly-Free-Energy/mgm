import { keepTenantOnlyToTenantPages } from "@/lib/gui/host/server/tenant-pages";
// Passthrough layout. The edge detail page draws no in-page path; its heading names the edge (#238).
// This file must exist to satisfy Next.js layout conventions but renders children directly.
export default async function EdgeDetailLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // As every (gui) page and layout does first: a nested layout renders
  // alongside the page on a client-side navigation (mgm#209), so it must
  // not depend on the page's own call, even before a read is added here.
  await keepTenantOnlyToTenantPages();
  return <>{children}</>;
}
