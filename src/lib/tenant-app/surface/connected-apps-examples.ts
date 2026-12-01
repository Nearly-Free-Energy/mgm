import "server-only";

/**
 * Examples of the `tenant.connected-apps` view, so every GUI can be tested
 * against it: a tenant with the command line signed in on two machines and
 * an app MGM no longer lists, and a tenant with nothing connected, built the
 * way the loader builds them.
 */
import type { ModelOf } from "@/lib/gui/contract";
import { createFmt } from "@/lib/gui/fmt";
import type { LoadedModel } from "@/lib/gui/surface";
import type { ConnectedApp } from "@/lib/auth/connected-apps";
import { buildConnectedAppsModel } from "./connected-apps-model";

const APPS: ConnectedApp[] = [
  {
    clientId: "00000000-0000-4000-8000-0000000000e1",
    kind: "operator",
    label: "MGM CLI",
    grantedAt: "2026-11-18T09:30:00+00:00",
    sessions: 2,
  },
  {
    clientId: "00000000-0000-4000-8000-0000000000e2",
    kind: null,
    label: null,
    grantedAt: "2026-10-02T14:05:00+00:00",
    sessions: 0,
  },
];

const fmt = createFmt({ locale: "en-GB" });

export const TENANT_CONNECTED_APPS_LOADED_EXAMPLES: readonly LoadedModel<"collection">[] = [
  buildConnectedAppsModel(APPS, fmt),
  buildConnectedAppsModel([], fmt),
];

/**
 * Each loaded model with the fields the host fills for a tenant view, as a
 * GUI receives it: no organization, trail, attached views or actions
 * (dispatchTenantView in src/lib/gui/host/server/view.ts).
 */
export const TENANT_CONNECTED_APPS_EXAMPLES: readonly ModelOf<"collection">[] = TENANT_CONNECTED_APPS_LOADED_EXAMPLES.map(
  (loaded) => ({
    ...loaded,
    // The host resolves the rows' and the empty state's actions too; a
    // tenant view gets none, and these models link none.
    body: {
      ...loaded.body,
      rows: loaded.body.rows.map((row) => ({ ...row, actions: [] })),
      empty: { title: loaded.body.empty.title, ...(loaded.body.empty.text ? { text: loaded.body.empty.text } : {}) },
    },
    type: "view",
    view: "tenant.connected-apps",
    kind: "collection",
    org: null,
    trail: [],
    actions: [],
    links: loaded.links ?? [],
    attached: [],
  })
);
