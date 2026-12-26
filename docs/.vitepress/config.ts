import { existsSync, statSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type DefaultTheme } from "vitepress";

// MGM's documentation site. The pages are the Markdown in this directory
// (docs/), read in place, so the files CLAUDE.md, the tests and the README
// name by path stay where they are. The site is its own package
// (docs/package.json): the MGM app neither installs nor builds it.

const REPOSITORY = "https://github.com/Nearly-Free-Energy/mgm";
const BRANCH = "main";

const here = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(here, "../..");
const docsRoot = join(repositoryRoot, "docs");

// Files in docs/ that are kept in the repository and left off the site. A
// link to one of them goes to the file on GitHub (see sourceLinks). Notes
// about one installation's history belong in that installation's own records,
// not here (#39), so the list is empty today.
const NOT_ON_SITE: string[] = [];

// GitHub Pages serves a project site under /<repository>/. A custom domain
// serves from the root: build with DOCS_BASE=/ then.
const base = process.env.DOCS_BASE ?? "/mgm/";

/**
 * The docs were written to be read on GitHub, so they link to files all over
 * the repository (`../src/lib/roles.ts`, `../CONTRIBUTING.md`, `api/openapi.json`,
 * `runbooks/`). A link to a page of this site is left alone, and VitePress
 * fails the build when its target is missing. Every other relative link is
 * pointed at the file or directory on GitHub, and the build fails when that
 * path does not exist in the checkout, so a moved file is caught either way.
 */
function sourceLinks(md: import("markdown-it").default): void {
  md.core.ruler.push("mgm-source-links", (state) => {
    const page: string | undefined = state.env?.relativePath;
    if (!page) return;
    for (const block of state.tokens) {
      for (const token of block.children ?? []) {
        if (token.type !== "link_open") continue;
        const href = token.attrGet("href");
        if (!href || /^([a-z][a-z0-9+.-]*:|\/|#)/i.test(href)) continue;
        const [, path, suffix] = /^([^?#]*)(.*)$/.exec(href)!;
        const target = posix.normalize(posix.join(posix.dirname(page), decodeURI(path)));
        const insideDocs = !target.startsWith("../");
        const isPage =
          insideDocs &&
          !NOT_ON_SITE.includes(target) &&
          (target.endsWith(".md") || existsSync(join(docsRoot, `${target}.md`)) || existsSync(join(docsRoot, target, "index.md")));
        if (isPage) continue;
        const repositoryPath = posix.normalize(posix.join("docs", target));
        const onDisk = join(repositoryRoot, repositoryPath);
        if (!existsSync(onDisk)) {
          throw new Error(`docs/${page} links to ${href}, which is neither a page of the site nor a path in the repository`);
        }
        const kind = statSync(onDisk).isDirectory() ? "tree" : "blob";
        token.attrSet("href", `${REPOSITORY}/${kind}/${BRANCH}/${repositoryPath}${suffix}`);
        token.attrSet("target", "_blank");
        token.attrSet("rel", "noreferrer");
      }
    }
  });
}

/** A heading's id as GitHub derives it: lowercase, punctuation dropped, spaces to hyphens. */
function githubSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");
}

const start: DefaultTheme.SidebarItem[] = [
  {
    text: "Get started",
    items: [
      { text: "What is MGM?", link: "/start/" },
      { text: "Quick start", link: "/start/quickstart" },
      { text: "How MGM is organised", link: "/start/concepts" },
      { text: "What is supported", link: "/start/status" },
    ],
  },
];

const install: DefaultTheme.SidebarItem[] = [
  {
    text: "Install",
    items: [
      { text: "Choose a path", link: "/install/" },
      { text: "What an installation needs", link: "/install/requirements" },
      { text: "Vercel and Supabase Cloud", link: "/install/vercel" },
      { text: "Docker image and Supabase Cloud", link: "/install/docker" },
      { text: "First sign-in and first organization", link: "/install/first-run" },
      { text: "Upgrade", link: "/install/upgrade" },
      { text: "Dry run of the local paths", link: "/install/dry-run" },
    ],
  },
  {
    text: "Source documents",
    items: [
      { text: "Setup and configuration", link: "/setup" },
      { text: "Releasing and deploying", link: "/releasing" },
    ],
  },
];

const operate: DefaultTheme.SidebarItem[] = [
  {
    text: "Operate",
    items: [
      { text: "Running an installation", link: "/operate/" },
      { text: "Turn plugins on and off", link: "/operate/plugins" },
      { text: "Payments rollout", link: "/payments-rollout" },
      { text: "Billing periods from before tariff pinning", link: "/release3-tariff-reconciliation" },
      { text: "Try payments with the Pesapal sandbox", link: "/operate/pesapal-sandbox" },
      { text: "Getting your data out", link: "/operate/data-export" },
      { text: "Troubleshooting", link: "/operate/troubleshooting" },
    ],
  },
  {
    text: "Runbooks",
    items: [
      { text: "Backup and restore", link: "/runbooks/backup-and-restore" },
      { text: "Credential encryption key", link: "/runbooks/dek" },
      { text: "Credential key maintenance", link: "/runbooks/credential-key-maintenance" },
      { text: "Emergency sign-in", link: "/runbooks/emergency-sign-in" },
    ],
  },
];

const plugins: DefaultTheme.SidebarItem[] = [
  {
    text: "Plugins",
    items: [
      { text: "Catalogue", link: "/plugins/" },
      { text: "Get a plugin listed", link: "/plugins/listing" },
    ],
  },
  {
    text: "Bundled plugins",
    items: [
      { text: "Organization directory", link: "/plugins/organization-directory" },
      { text: "Community management", link: "/plugins/community-management" },
      { text: "Metering", link: "/plugins/metering" },
      { text: "Billing", link: "/plugins/billing" },
      { text: "Payments", link: "/plugins/payments" },
      { text: "Pesapal", link: "/plugins/pesapal" },
      { text: "Tenant app", link: "/plugins/tenant-app" },
      { text: "Investigations", link: "/plugins/operations" },
      { text: "Assistant", link: "/plugins/assistant" },
      { text: "Notifying", link: "/plugins/notifying" },
      { text: "Monitoring", link: "/plugins/monitoring" },
      { text: "ERPNext", link: "/plugins/erpnext" },
      { text: "Site checks", link: "/plugins/site-checks" },
    ],
  },
];

const build: DefaultTheme.SidebarItem[] = [
  {
    text: "Build a plugin",
    items: [
      { text: "Where to begin", link: "/build/" },
      { text: "Write your first plugin", link: "/build/tutorial" },
      { text: "Anatomy of a plugin", link: "/build/anatomy" },
      { text: "Plugin reference", link: "/build/reference" },
      { text: "Cookbook", link: "/build/cookbook" },
      { text: "Shipping a plugin", link: "/build/shipping" },
      { text: "The Cordis runtime", link: "/cordis-runtime" },
      { text: "The GUI contract (ADR-006)", link: "/adr/ADR-006-gui-contract-v0" },
      { text: "Why Cordis (ADR-001)", link: "/adr/ADR-001-cordis-runtime-position" },
    ],
  },
];

const reference: DefaultTheme.SidebarItem[] = [
  {
    text: "Reference",
    items: [
      { text: "Overview", link: "/reference/" },
      { text: "API", link: "/reference/api" },
      { text: "Command line", link: "/reference/cli" },
      { text: "Entity model", link: "/entity-model" },
      { text: "Operating model", link: "/operating-model" },
      { text: "Pilot import module", link: "/pilot-import" },
    ],
  },
  {
    text: "Investigations and the assistant",
    collapsed: true,
    items: [
      { text: "Investigation evidence", link: "/investigation-evidence" },
      { text: "Investigation cases", link: "/investigation-cases" },
      { text: "Agent evaluation", link: "/agent-evaluation" },
    ],
  },
  {
    text: "Site checks",
    collapsed: true,
    items: [{ text: "Site checks design (draft)", link: "/site-checks" }],
  },
  {
    text: "Decision records",
    collapsed: false,
    items: [
      { text: "ADR-001 Cordis runtime", link: "/adr/ADR-001-cordis-runtime-position" },
      { text: "ADR-002 CI build gate and merge controls", link: "/adr/ADR-002-ci-build-gate-and-merge-controls" },
      { text: "ADR-003 Runtime public configuration", link: "/adr/ADR-003-runtime-public-configuration" },
      { text: "ADR-004 CI Supabase image source", link: "/adr/ADR-004-ci-supabase-image-source" },
      { text: "ADR-005 Synthetic billing readings", link: "/adr/ADR-005-synthetic-metering-plugin" },
      { text: "ADR-006 GUI contract v0", link: "/adr/ADR-006-gui-contract-v0" },
      { text: "ADR-007 Agentic operation and the model data boundary", link: "/adr/ADR-007-agentic-operation-and-model-data-boundary" },
      { text: "ADR-008 Sign-in for clients that are not a browser", link: "/adr/ADR-008-sign-in-for-clients-that-are-not-a-browser" },
      { text: "ADR-009 Assistant harness, outbound data and run limits", link: "/adr/ADR-009-assistant-harness-outbound-data-and-run-limits" },
      { text: "ADR-010 Unattended work and worker identity", link: "/adr/ADR-010-unattended-work-and-worker-identity" },
      { text: "ADR-011 Monitoring and Notifying", link: "/adr/ADR-011-monitoring-and-notifying" },
      { text: "ADR-012 The ERPNext plugin", link: "/adr/ADR-012-erpnext-plugin" },
      { text: "ADR-013 Site checks plugin (proposed)", link: "/adr/ADR-013-site-checks-plugin" },
    ],
  },
];

const community: DefaultTheme.SidebarItem[] = [
  {
    text: "Community",
    items: [
      { text: "Take part", link: "/community/" },
      { text: "Contribute", link: "/community/contributing" },
      { text: "Get help", link: "/community/support" },
      { text: "Report a security problem", link: "/community/security" },
      { text: "How the project is run", link: "/community/governance" },
      { text: "Sponsor MGM", link: "/community/sponsor" },
      { text: "Forks and the MGM name", link: "/community/forks" },
    ],
  },
];

export default defineConfig({
  srcExclude: NOT_ON_SITE,
  base,
  lang: "en",
  title: "MGM",
  titleTemplate: ":title · MGM",
  description:
    "MGM (Microgrid Manager) is free software for running community microgrids: sites, tenants, meters, billing and payments, each as a plugin.",
  cleanUrls: true,
  // The setup guide links to the reader's own machine (the dev server, the
  // mail catcher). Every other link is checked.
  ignoreDeadLinks: "localhostLinks",
  lastUpdated: true,
  head: [["link", { rel: "icon", href: `${base}icon.svg`, type: "image/svg+xml" }]],
  markdown: {
    config: sourceLinks,
    // The same ids GitHub gives headings, so a #fragment written for the file
    // on GitHub also works on the site ("The command line's archive" is
    // #the-command-lines-archive in both). check-site.mjs checks every
    // fragment against the built pages.
    anchor: { slugify: githubSlug },
  },
  vite: {
    // An inline PostCSS configuration stops Vite searching upwards from
    // docs/, where it would find the MGM app's postcss.config.mjs and its
    // Tailwind plugin, which this site neither uses nor installs.
    css: { postcss: { plugins: [] } },
  },
  themeConfig: {
    logo: "/icon.svg",
    nav: [
      { text: "Get started", link: "/start/", activeMatch: "^/start/" },
      { text: "Install", link: "/install/", activeMatch: "^/(install/|setup)" },
      { text: "Operate", link: "/operate/", activeMatch: "^/(operate/|runbooks/|payments-rollout|release3-tariff-reconciliation|releasing)" },
      { text: "Plugins", link: "/plugins/", activeMatch: "^/plugins/" },
      { text: "Build", link: "/build/", activeMatch: "^/(build/|cordis-runtime)" },
      {
        text: "Reference",
        link: "/reference/",
        activeMatch: "^/(reference/|adr/|entity-model|operating-model|investigation-|agent-evaluation|pilot-import)",
      },
      { text: "Community", link: "/community/", activeMatch: "^/community/" },
      { text: "Releases", link: `${REPOSITORY}/releases` },
    ],
    sidebar: {
      "/start/": start,
      "/install/": install,
      "/setup": install,
      "/operate/": operate,
      "/releasing": operate,
      "/payments-rollout": operate,
      "/release3-tariff-reconciliation": operate,
      "/pilot-import": reference,
      "/runbooks/": operate,
      "/plugins/": plugins,
      "/build/": build,
      "/cordis-runtime": build,
      "/reference/": reference,
      "/adr/": reference,
      "/entity-model": reference,
      "/operating-model": reference,
      "/investigation-evidence": reference,
      "/investigation-cases": reference,
      "/agent-evaluation": reference,
      "/site-checks": reference,
      "/community/": community,
    },
    outline: { level: [2, 3] },
    search: { provider: "local" },
    socialLinks: [{ icon: "github", link: REPOSITORY }],
    editLink: {
      pattern: `${REPOSITORY}/edit/${BRANCH}/docs/:path`,
      text: "Edit this page on GitHub",
    },
    footer: {
      message:
        'Free software under the <a href="https://www.eclipse.org/legal/epl-2.0/">Eclipse Public License 2.0</a>. Started and maintained by Nearly Free Energy.',
      copyright: "Copyright © the MGM contributors",
    },
  },
});
