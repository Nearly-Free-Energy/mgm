// Checks the built site (docs/.vitepress/dist) as a static host will serve it:
// every link and asset reference inside the site points under the base path
// at a file that exists, every #fragment names an id on its target page, the
// search index was built, and the Plugins page lists every bundled plugin's
// page. VitePress's own build checks links between Markdown pages but not
// fragments, links written in components, or the base path.
//
// Run after `npm run build`, from docs/: node .vitepress/check-site.mjs
// Reads DOCS_BASE as docs/.vitepress/config.ts does; set the same value for both.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(dirname(fileURLToPath(import.meta.url)), "dist");
const base = process.env.DOCS_BASE ?? "/mgm/";

if (!existsSync(dist)) {
  console.error(`No built site at ${dist}. Run "npm run build" first.`);
  process.exit(1);
}

function walk(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const files = walk(dist);
const pages = files.filter((file) => file.endsWith(".html"));
const problems = [];

/** The file a site path is served from, as GitHub Pages resolves it. */
function served(sitePath) {
  const path = decodeURIComponent(sitePath);
  const candidates = path.endsWith("/")
    ? [join(dist, path, "index.html")]
    : [join(dist, path), join(dist, `${path}.html`), join(dist, path, "index.html")];
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
}

const idsByFile = new Map();
function ids(file) {
  if (!idsByFile.has(file)) {
    const html = readFileSync(file, "utf8");
    idsByFile.set(file, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1])));
  }
  return idsByFile.get(file);
}

let checked = 0;
for (const page of pages) {
  const html = readFileSync(page, "utf8");
  const name = relative(dist, page);
  for (const match of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
    const reference = match[1].replaceAll("&amp;", "&");
    if (reference === "" || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(reference)) continue;
    checked += 1;

    const [beforeFragment, fragment] = reference.split("#");
    const path = beforeFragment.split("?")[0];

    if (path === "") {
      if (fragment && !ids(page).has(decodeURIComponent(fragment))) {
        problems.push(`${name}: #${fragment} names no id on the page`);
      }
      continue;
    }
    let sitePath;
    if (path.startsWith("/")) {
      if (!path.startsWith(base)) {
        problems.push(`${name}: "${reference}" is outside the base path ${base}`);
        continue;
      }
      sitePath = path.slice(base.length - 1);
    } else if (name === "404.html") {
      problems.push(`${name}: "${reference}" is relative, and this page is served at any depth`);
      continue;
    } else {
      // Relative to the page's own address: /a/b for a/b.html, /a/ for a/index.html.
      const address = `/${name.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "")}`;
      sitePath = new URL(path, `http://site${address}`).pathname;
    }
    const target = served(sitePath);
    if (!target) {
      problems.push(`${name}: "${reference}" is served by no file`);
      continue;
    }
    if (fragment && target.endsWith(".html") && !ids(target).has(decodeURIComponent(fragment))) {
      problems.push(`${name}: "${reference}" names no id on ${relative(dist, target)}`);
    }
  }
}

if (!files.some((file) => /localSearchIndex/.test(file))) {
  problems.push("The search index is missing: no localSearchIndex chunk under assets/");
}

// The catalogue is rendered into the page at build time, so a host with no
// JavaScript still serves the list.
const catalogue = served("/plugins/");
const cards = catalogue ? [...readFileSync(catalogue, "utf8").matchAll(/class="plugin-card"[^>]*href="([^"]+)"/g)] : [];
const pluginPages = pages.filter((page) => {
  const name = relative(dist, page);
  return /^plugins\/[^/]+\.html$/.test(name) && readFileSync(page, "utf8").includes('class="plugin-facts"');
});
if (!catalogue) {
  problems.push("The Plugins page is missing");
} else if (cards.length === 0 || cards.length !== pluginPages.length) {
  problems.push(`The Plugins page lists ${cards.length} plugins, and ${pluginPages.length} plugin pages were built`);
}

if (problems.length > 0) {
  console.error(`${problems.length} problem(s) in the built site:\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(
  `Built site is consistent: ${pages.length} pages, ${checked} internal references, ${cards.length} plugins listed, search index present.`,
);
