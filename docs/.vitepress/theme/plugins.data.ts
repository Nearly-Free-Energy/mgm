import { createContentLoader } from "vitepress";
import { MGM_BUNDLED_PLUGINS, isEnabledByDefault } from "../../../src/lib/plugins/bundled";

// The Plugins page is generated from the app's own plugin catalog, so it
// cannot list a plugin MGM does not bundle or miss one it does. Each bundled
// plugin has one page under docs/plugins/ whose frontmatter names it
// (`plugin: billing`) and adds what the catalog does not hold: a category, a
// one-line summary and whether the plugin sends an organization's data to a
// third party's service (a payment provider, a model provider). Systems the
// operator configures and runs for the installation, such as its mail server
// and its OpenEMS backend, are not marked: each plugin's page says what it
// reaches. The build fails when a bundled plugin has no page, a page
// names a plugin that is not bundled, or a page's frontmatter is incomplete.

export const CATEGORIES = ["Core", "Capability", "Provider", "Interface", "Assistance"] as const;
export type Category = (typeof CATEGORIES)[number];

export interface PluginEntry {
  name: string;
  displayName: string;
  version: string;
  description: string;
  summary: string;
  category: Category;
  core: boolean;
  enabledByDefault: boolean;
  /** The third party's service the plugin sends an organization's data to, when there is one. */
  outbound: string | null;
  dependencies: { name: string; displayName: string }[];
  dependents: { name: string; displayName: string }[];
  provides: string[];
  pages: string[];
  tables: string[];
  url: string;
}

declare const data: PluginEntry[];
export { data };

export default createContentLoader("plugins/*.md", {
  transform(pages): PluginEntry[] {
    const named = pages.filter((page) => page.frontmatter.plugin !== undefined);
    const label = (name: string) => MGM_BUNDLED_PLUGINS.find((p) => p.name === name)?.displayName ?? name;

    for (const page of named) {
      if (!MGM_BUNDLED_PLUGINS.some((p) => p.name === page.frontmatter.plugin)) {
        throw new Error(`${page.url} names the plugin "${page.frontmatter.plugin}", which MGM does not bundle`);
      }
    }

    return MGM_BUNDLED_PLUGINS.map((plugin) => {
      const matches = named.filter((page) => page.frontmatter.plugin === plugin.name);
      if (matches.length !== 1) {
        throw new Error(
          `The bundled plugin "${plugin.name}" needs exactly one page under docs/plugins/ with "plugin: ${plugin.name}" in its frontmatter; found ${matches.length}`,
        );
      }
      const [{ frontmatter, url }] = matches;
      if (!CATEGORIES.includes(frontmatter.category)) {
        throw new Error(`${url}: "category" must be one of ${CATEGORIES.join(", ")}`);
      }
      if (typeof frontmatter.summary !== "string" || frontmatter.summary.length === 0 || frontmatter.summary.length > 160) {
        throw new Error(`${url}: "summary" must be one line of at most 160 characters`);
      }
      if (frontmatter.outbound !== undefined && typeof frontmatter.outbound !== "string") {
        throw new Error(`${url}: "outbound", when present, names in a few words the third party data is sent to`);
      }
      return {
        name: plugin.name,
        displayName: plugin.displayName,
        version: plugin.version,
        description: plugin.description,
        summary: frontmatter.summary,
        category: frontmatter.category,
        core: plugin.core,
        enabledByDefault: isEnabledByDefault(plugin),
        outbound: frontmatter.outbound ?? null,
        dependencies: plugin.dependencies.map((name) => ({ name, displayName: label(name) })),
        dependents: MGM_BUNDLED_PLUGINS.filter((other) => other.dependencies.includes(plugin.name)).map((other) => ({
          name: other.name,
          displayName: other.displayName,
        })),
        provides: plugin.provides,
        pages: plugin.pages.map((page) => page.path),
        tables: plugin.tables,
        url,
      };
    });
  },
});
