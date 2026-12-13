// Organization > Email — server component test for the name it gives the
// shell's context path (#238: the path stopped at the organization, so Email
// was never named).

import React from "react";
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/lib/gui/host/server/tenant-pages", () => ({ keepTenantOnlyToTenantPages: async () => {} }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
const { canAccess, pageTrail } = vi.hoisted(() => ({ canAccess: vi.fn(), pageTrail: vi.fn() }));
vi.mock("@/lib/auth/access", () => ({ currentUserCanAccessOrg: canAccess }));
vi.mock("@/components/email/sender-settings", () => ({ SenderSettings: () => null }));
vi.mock("@/lib/gui/host/client/view-boundary", () => ({
  PageTrail: (props: unknown) => {
    pageTrail(props);
    return null;
  },
}));

import EmailSettings from "./page";

describe("EmailSettings", () => {
  it("names itself after the organization in the shell's context path", async () => {
    canAccess.mockResolvedValueOnce(true);
    renderToStaticMarkup((await EmailSettings({ params: Promise.resolve({ id: "org-1" }) })) as React.ReactElement);
    expect(pageTrail).toHaveBeenCalledWith({ crumbs: [{ label: "Email", href: "/organizations/org-1/email" }] });
  });

  it("names nothing for an organization the caller cannot reach", async () => {
    pageTrail.mockClear();
    canAccess.mockResolvedValueOnce(false);
    await expect(EmailSettings({ params: Promise.resolve({ id: "org-2" }) })).rejects.toThrow("NEXT_NOT_FOUND");
    expect(pageTrail).not.toHaveBeenCalled();
  });
});
