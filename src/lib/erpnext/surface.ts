import "server-only";

/**
 * What the ERPNext plugin contributes to GUIs (src/lib/gui/surface.ts; RFC
 * #494 § 4.3, § 7, § 14 amendment 10): three actions,
 * `erpnext.save-connection`, `erpnext.test-connection` and
 * `erpnext.save-mapping`. No view yet: the setup and postings views come
 * with their own pull request, and until then a person or the CLI starts
 * each action from the catalog (`startsFrom: "any"`), since no view
 * supplies its values. The setup page's pull request may move them to
 * `"view"` once its view prefills them.
 *
 * All three are human only and `targeted: false`: a person sets up and
 * tests their organization's books, and no other plugin's view is a place
 * to start any of them.
 *
 * Saving is a write with no confirmation; the person types every value,
 * and the API secret is write-only, never shown or prefilled. Its repeat
 * is "unsafe": any save that passes a secret makes the connection
 * unverified, the same secret included (20261214100000), so sending it
 * twice is not the same as sending it once.
 *
 * Testing is a write, not an external action: it changes nothing in the
 * books and contacts no person, and records only whether the connection is
 * verified; it also checks the saved mapping against the books, which
 * records nothing. Its repeat is "unsafe": every test calls the books again
 * and may record a different result.
 *
 * Saving the mapping is a write with no confirmation; it calls no books.
 * Its repeat is "safe": fn_erpnext_save_mapping changes nothing, not the
 * version, the time or who changed it, when the same mapping is saved
 * again (20261214120000), and src/lib/gui/__tests__/repeat/erpnext.ts
 * sends it twice to show it.
 *
 * None declares `whilePluginOff`: each route refuses while the plugin is
 * off, as the database functions it calls do.
 */
import type { Contribution } from "@/lib/gui/surface";
import { ERPNEXT_PLUGIN_NAME } from "@/lib/plugins/bundled";
import {
  SAVE_CONNECTION_BODY_VERSION,
  SAVE_MAPPING_BODY_VERSION,
  SaveConnectionBody,
  SaveMappingBody,
  TEST_CONNECTION_BODY_VERSION,
  TestConnectionBody,
} from "./schemas";

export const SAVE_CONNECTION_ACTION = { id: "erpnext.save-connection", title: "Save the ERPNext connection" } as const;
export const TEST_CONNECTION_ACTION = { id: "erpnext.test-connection", title: "Test the ERPNext connection" } as const;
export const SAVE_MAPPING_ACTION = { id: "erpnext.save-mapping", title: "Save the ERPNext account mapping" } as const;

export const ERPNEXT_SURFACE: Contribution = {
  plugin: ERPNEXT_PLUGIN_NAME,
  actions: [
    {
      ...SAVE_CONNECTION_ACTION,
      target: "organization",
      input: SaveConnectionBody,
      inputVersion: SAVE_CONNECTION_BODY_VERSION,
      method: "PUT",
      path: "/api/organizations/[id]/erpnext/connection",
      bind: { path: { id: "organization" } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "unsafe",
      targeted: false,
      startsFrom: "any",
    },
    {
      ...TEST_CONNECTION_ACTION,
      target: "organization",
      input: TestConnectionBody,
      inputVersion: TEST_CONNECTION_BODY_VERSION,
      method: "POST",
      path: "/api/organizations/[id]/erpnext/test",
      bind: { path: { id: "organization" } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "unsafe",
      targeted: false,
      startsFrom: "any",
    },
    {
      ...SAVE_MAPPING_ACTION,
      target: "organization",
      input: SaveMappingBody,
      inputVersion: SAVE_MAPPING_BODY_VERSION,
      method: "PUT",
      path: "/api/organizations/[id]/erpnext/mapping",
      bind: { path: { id: "organization" } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "safe",
      targeted: false,
      startsFrom: "any",
    },
  ],
};
