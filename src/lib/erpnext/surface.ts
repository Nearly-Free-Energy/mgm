import "server-only";

/**
 * What the ERPNext plugin contributes to GUIs (src/lib/gui/surface.ts; RFC
 * #494 § 4.3, § 14 amendment 10): two actions, `erpnext.save-connection`
 * and `erpnext.test-connection`. No view yet: the setup and postings views
 * come with their own pull request, and until then a person or the CLI
 * starts either action from the catalog (`startsFrom: "any"`), since no
 * view supplies its values.
 *
 * Both are human only and `targeted: false`: a person sets up and tests
 * their organization's books, and no other plugin's view is a place to
 * start either.
 *
 * Saving is a write with no confirmation; the person types every value,
 * and the API secret is write-only, never shown or prefilled. Its repeat
 * is "unsafe": any save that passes a secret makes the connection
 * unverified, the same secret included (20261214100000), so sending it
 * twice is not the same as sending it once.
 *
 * Testing is a write, not an external action: it changes nothing in the
 * books and contacts no person, and records only whether the connection is
 * verified. Its repeat is "unsafe": every test calls the books again and
 * may record a different result.
 *
 * Neither declares `whilePluginOff`: both routes refuse while the plugin is
 * off, as the database functions they call do.
 */
import type { Contribution } from "@/lib/gui/surface";
import { ERPNEXT_PLUGIN_NAME } from "@/lib/plugins/bundled";
import {
  SAVE_CONNECTION_BODY_VERSION,
  SaveConnectionBody,
  TEST_CONNECTION_BODY_VERSION,
  TestConnectionBody,
} from "./schemas";

export const SAVE_CONNECTION_ACTION = { id: "erpnext.save-connection", title: "Save the ERPNext connection" } as const;
export const TEST_CONNECTION_ACTION = { id: "erpnext.test-connection", title: "Test the ERPNext connection" } as const;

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
  ],
};
