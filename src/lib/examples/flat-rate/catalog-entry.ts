/**
 * What the tutorial's plugin would add to the catalog
 * (src/lib/plugins/bundled.ts) if it were bundled. It is not: nothing adds
 * this entry to MGM_BUNDLED_PLUGINS, so Settings does not list it and the
 * runtime's gate does not know it. __tests__/gating.test.ts hands it to a
 * gate of its own to show what a catalog entry gives a plugin.
 *
 * `MgmPluginName` is a closed list of the bundled names, so the cast below
 * stands in for adding the name there. If the plugin is ever bundled, the
 * name goes into that type, this entry into the catalog, and a migration
 * names the plugin in the database (docs/cordis-runtime.md § "The gate").
 */
import { METERING_PLUGIN_NAME, type BundledPlugin, type MgmPluginName } from "@/lib/plugins/bundled";

export const FLAT_RATE_PLUGIN_NAME = "example-flat-rate" as MgmPluginName;

export const FLAT_RATE_PLUGIN: BundledPlugin = {
  name: FLAT_RATE_PLUGIN_NAME,
  alias: "example",
  version: "0.1.0",
  displayName: "Flat-rate example",
  description: "A metering source that gives every meter the same energy each day. The plugin tutorial's example.",
  dependencies: [METERING_PLUGIN_NAME],
  core: false,
  defaultEnabled: false,
  provides: ["flat-rate metering source"],
  routes: [],
  pages: [],
  tables: [],
};
