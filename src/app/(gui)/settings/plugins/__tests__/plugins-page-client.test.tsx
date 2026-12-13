import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type React from "react";
import { PluginsPageClient } from "../plugins-page-client";

describe("PluginsPageClient", () => {
  it("renders versions, dependencies, readiness, and audit history", () => {
    const html = renderToStaticMarkup(
      (
        <PluginsPageClient
          orgs={[
            {
              id: "org-1",
              name: "Acme Energy",
              plugins: [
                {
                  name: "organization-directory",
                  displayName: "Organization directory",
                  description: "org stuff",
                  version: "0.1.0",
                  enabled: true,
                  core: true,
                  dependencies: [],
                  disabledDependencies: [],
                  ready: true,
                  provides: [],
                },
                {
                  name: "community-management",
                  displayName: "Community management",
                  description: "community stuff",
                  version: "0.1.0",
                  enabled: false,
                  core: false,
                  dependencies: ["organization-directory"],
                  disabledDependencies: [],
                  ready: true,
                  provides: [],
                },
              ],
              audit: [
                {
                  id: "audit-1",
                  plugin_name: "community-management",
                  action: "disabled",
                  previous_enabled: true,
                  new_enabled: false,
                  actor_user_id: "user-1",
                  created_at: "2026-09-25T00:00:00Z",
                },
              ],
            },
          ]}
        />
      ) as React.ReactElement
    );

    expect(html).toContain("Community management");
    expect(html).toContain("0.1.0");
    expect(html).toContain("Organization directory");
    expect(html).toContain("Ready");
    expect(html).toContain("Disabled");
    expect(html).toContain("was disabled");
    expect(html).toContain("Core — always enabled");
  });

  it("says what a disabled tenant app means instead of the write-refusal note", () => {
    const html = renderToStaticMarkup(
      (
        <PluginsPageClient
          orgs={[
            {
              id: "org-1",
              name: "Acme Energy",
              plugins: [
                {
                  name: "tenant-app",
                  displayName: "Tenant app",
                  description: "tenant stuff",
                  version: "0.1.0",
                  enabled: false,
                  core: false,
                  dependencies: ["metering", "community-management"],
                  disabledDependencies: [],
                  ready: true,
                  provides: [],
                },
              ],
              audit: [],
            },
          ]}
        />
      ) as React.ReactElement
    );

    expect(html).toContain("tenants cannot open the tenant app");
    expect(html).not.toContain("fail closed");
  });
  it("says what a disabled operations plugin refuses and that stored investigations stay readable, instead of the write-refusal note", () => {
    const html = renderToStaticMarkup(
      (
        <PluginsPageClient
          orgs={[
            {
              id: "org-1",
              name: "Acme Energy",
              plugins: [
                {
                  name: "operations",
                  displayName: "Investigations",
                  description: "investigation stuff",
                  version: "0.1.0",
                  enabled: false,
                  core: false,
                  dependencies: ["community-management"],
                  disabledDependencies: [],
                  ready: true,
                  provides: [],
                },
              ],
              audit: [],
            },
          ]}
        />
      ) as React.ReactElement
    );

    expect(html).toContain(
      "While it is off, no investigation can be started, continued or cancelled, and the assistant cannot be asked about one. Stored investigations stay readable."
    );
    expect(html).not.toContain("changes nothing yet");
    expect(html).not.toContain("fail closed");
    expect(html).not.toContain("keep existing records");
  });
});
