/**
 * Keeps the plugin-author pages honest (docs/build/tutorial.md, cookbook.md
 * and reference.md).
 *
 * The convention: a fenced `ts` block in those pages is copied from a file,
 * and the line before the fence names it in an HTML comment,
 *
 *     <!-- source: src/lib/examples/flat-rate/provider.ts -->
 *
 * The comment is not shown on the site, so the block is followed by a line
 * a reader does see, "Source:" with a link to the same file. This test fails
 * when a `ts` block has no such comment, when the file is missing, when the
 * block is not found in the file character for character, indentation
 * included, or when the visible line names another file. It also checks the tutorial's "Proved
 * by" lists against the test files they name, the Cordis version the pages
 * state against package.json, and the reference's list of request services
 * against REQUEST_SERVICES.
 *
 * If the pages move or the convention changes, change this test with them:
 * the pages say a test checks their code.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import * as path from "node:path";
import { REQUEST_SERVICES } from "@/lib/runtime/scope";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const EXAMPLES = "src/lib/examples/";
const PAGES = ["docs/build/tutorial.md", "docs/build/cookbook.md", "docs/build/reference.md"] as const;
const TUTORIAL = PAGES[0];

const read = (file: string) => readFileSync(path.join(REPO_ROOT, file), "utf8");

type Block = {
  page: string;
  line: number;
  language: string;
  source: string | null;
  code: string;
  /** The first line with text after the block. */
  caption: string;
};

const SOURCE_LINE = /^<!-- source: (\S+) -->$/;

/** Every fenced block of a page, with the file its preceding comment names. */
function fencedBlocks(page: string): Block[] {
  const lines = read(page).split("\n");
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^```(\S*)\s*$/.exec(lines[i]);
    if (!open) continue;
    const end = lines.indexOf("```", i + 1);
    if (end === -1) throw new Error(`${page}:${i + 1} opens a code block that never closes`);
    blocks.push({
      page,
      line: i + 1,
      language: open[1],
      source: SOURCE_LINE.exec(lines[i - 1] ?? "")?.[1] ?? null,
      code: lines.slice(i + 1, end).join("\n"),
      caption: lines.slice(end + 1).find((line) => line.trim() !== "") ?? "",
    });
    i = end;
  }
  return blocks;
}

const blocks = PAGES.flatMap(fencedBlocks);
const sourced = blocks.filter((block) => block.source !== null);

describe("the plugin-author pages quote the repository's code", () => {
  it("finds the pages and their quoted code", () => {
    for (const page of PAGES) expect(existsSync(path.join(REPO_ROOT, page)), page).toBe(true);
    // The tutorial quotes each of the example's five files and its composer.
    const quoted = new Set(sourced.filter((block) => block.page === TUTORIAL).map((block) => block.source));
    const example = readdirSync(path.join(REPO_ROOT, EXAMPLES, "flat-rate")).map((file) => `${EXAMPLES}flat-rate/${file}`);
    for (const file of [...example, `${EXAMPLES}__tests__/compose-usage-estimate.ts`]) {
      expect(quoted, `${TUTORIAL} quotes ${file}`).toContain(file);
    }
  });

  it("names a source file for every TypeScript block", () => {
    const unsourced = blocks
      .filter((block) => /^(ts|tsx|typescript)$/.test(block.language) && block.source === null)
      .map((block) => `${block.page}:${block.line}`);
    expect(unsourced).toEqual([]);
  });

  it("marks no line as a source without a code block after it", () => {
    for (const page of PAGES) {
      const lines = read(page).split("\n");
      lines.forEach((line, index) => {
        if (/<!--\s*source:/.test(line)) {
          expect(line, `${page}:${index + 1}`).toMatch(SOURCE_LINE);
          expect(lines[index + 1], `${page}:${index + 2}`).toMatch(/^```\S+\s*$/);
        }
      });
    }
  });

  it.each(sourced.map((block) => [`${block.page}:${block.line}`, block] as const))(
    "%s appears verbatim in the file it names",
    (_where, block) => {
      const source = block.source as string;
      expect(source.startsWith("src/"), `${source} is under src/`).toBe(true);
      expect(source).not.toContain("..");
      expect(existsSync(path.join(REPO_ROOT, source)), `${source} exists`).toBe(true);
      expect(block.code.trim().length).toBeGreaterThan(0);
      expect(read(source).includes(block.code), `the block is not in ${source} as written`).toBe(true);
    }
  );

  it("shows the reader each block's file, in a Source line that links to it", () => {
    for (const block of sourced) {
      expect(block.caption, `${block.page}:${block.line}`).toBe(
        `Source: [\`${block.source}\`](https://github.com/Nearly-Free-Energy/mgm/blob/main/${block.source})`
      );
    }
  });

  it("takes the tutorial's code only from the example", () => {
    for (const block of sourced.filter((candidate) => candidate.page === TUTORIAL)) {
      expect(block.source, `${block.page}:${block.line}`).toMatch(new RegExp(`^${EXAMPLES}`));
    }
  });
});

describe("the tutorial names tests that exist", () => {
  const PROOF = /^- `([a-z-]+\.test\.ts)`: "(.+)"$/;
  const proofs = read(TUTORIAL)
    .split("\n")
    .map((line) => PROOF.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({ file: match[1], name: match[2] }));

  /** The names of the tests in one of the example's test files. */
  const testNames = (file: string) =>
    [...read(`${EXAMPLES}__tests__/${file}`).matchAll(/^\s*it\("((?:[^"\\]|\\.)+)"/gm)].map((match) => match[1]);

  it("lists at least one proof for each of lifecycle, isolation, registration and gating", () => {
    for (const file of ["lifecycle.test.ts", "isolation.test.ts", "provider-registration.test.ts", "gating.test.ts"]) {
      expect(proofs.some((proof) => proof.file === file), file).toBe(true);
    }
  });

  it("names each test as its file does", () => {
    const missing = proofs
      .filter((proof) => !testNames(proof.file).includes(proof.name))
      .map((proof) => `${proof.file}: ${proof.name}`);
    expect(missing).toEqual([]);
  });

  it("leaves none of those files' tests out", () => {
    for (const file of new Set(proofs.map((proof) => proof.file))) {
      const listed = proofs.filter((proof) => proof.file === file).map((proof) => proof.name);
      expect(testNames(file).filter((name) => !listed.includes(name)), file).toEqual([]);
    }
  });
});

describe("the pages state what the repository pins", () => {
  const cordis = (JSON.parse(read("package.json")) as { dependencies: Record<string, string> }).dependencies.cordis;

  it("pins Cordis exactly, and the tutorial and the shipping page state that version", () => {
    expect(cordis).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/);
    for (const page of [TUTORIAL, "docs/build/shipping.md"]) {
      const stated = [...read(page).matchAll(/Cordis `(\d[^`]*)`/g)].map((match) => match[1]);
      expect(stated.length, `${page} states the Cordis version`).toBeGreaterThan(0);
      for (const version of stated) expect(version, page).toBe(cordis);
    }
  });

  it("lists every request service in the reference, and no other", () => {
    const section = /## Request services\n([\s\S]*?)\n## /.exec(read("docs/build/reference.md"))?.[1] ?? "";
    const listed = [...section.matchAll(/^\| `([A-Za-z]+)` \|/gm)].map((match) => match[1]);
    expect(listed).toEqual([...REQUEST_SERVICES]);
  });
});
