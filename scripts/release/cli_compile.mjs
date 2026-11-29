// Compile the mgm command line's TypeScript sources to JavaScript for the
// release archive.
//
//   node cli_compile.mjs SOURCE ENTRY OUT
//
// cli_archive.py runs this; see docs/releasing.md. SOURCE is the tree being
// built (the commit's export, with its npm ci done), ENTRY the command's
// source relative to SOURCE (the `bin` of packages/mgm-cli/package.json) and
// OUT the directory the JavaScript goes to.
//
// Why compile: Node.js runs the CLI's .ts sources as they are in a checkout,
// but refuses to strip types from a file under node_modules, which is where
// `npm install -g` puts the archive. So the archive carries JavaScript.
//
// It follows the modules the command loads, starting at ENTRY, and compiles
// each with the TypeScript that SOURCE's lockfile installs (transpileModule:
// types erased, nothing downlevelled, relative `.ts` specifiers rewritten to
// `.js`). Each compiled file goes to OUT at its path relative to SOURCE, with
// `.js` for `.ts`, so a relative import between two files resolves in OUT as
// it does in SOURCE. An `import type` is erased, so the module it names is
// not followed and not shipped. An inline `import { type X }` leaves
// `import {}`, so its module is followed and shipped.
//
// Prints one JSON object on stdout:
//   {"files": [source paths, sorted],
//    "packages": [{"file", "specifier", "builtin"}], "problems": [text]}
// "packages" lists every import that is neither relative nor a `node:`
// built-in, with "builtin" true for a built-in named without `node:`;
// cli_archive.py decides what to do with them. "problems" lists a relative
// import of a .node file, one that names no .ts file inside SOURCE, a module
// reached through a symlink (its target, perhaps outside SOURCE, would ship as
// a regular file) or named in a case the file does not have, an import() whose
// module is not a string literal (it would be neither followed nor checked),
// and any syntax error.
// Exit codes: 0 the JSON was printed (whatever it holds), 2 usage error or
// TypeScript could not be loaded.
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import * as path from "node:path";

const [source, entry, out, ...extra] = process.argv.slice(2);
if (!source || !entry || !out || extra.length > 0) {
  process.stderr.write("usage: node cli_compile.mjs SOURCE ENTRY OUT\n");
  process.exit(2);
}

if (path.isAbsolute(entry) || path.posix.normalize(entry).startsWith("../") || !entry.endsWith(".ts")) {
  process.stderr.write("cli_compile.mjs: ENTRY must be a .ts file relative to SOURCE, inside it\n");
  process.exit(2);
}
// The native realpath, because the JavaScript one keeps the case it is given
// on a case-insensitive filesystem, so a wrong-case import would pass below.
const root = realpathSync.native(source);
let ts;
try {
  ts = createRequire(path.join(root, "package.json"))("typescript");
} catch (error) {
  process.stderr.write(`cli_compile.mjs: TypeScript is not installed in ${root} (run npm ci there): ${error.message}\n`);
  process.exit(2);
}

const options = {
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.ESNext,
  verbatimModuleSyntax: true,
  rewriteRelativeImportExtensions: true,
  newLine: ts.NewLineKind.LineFeed,
};

const isFile = (file) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

// The offsets of every import() call whose argument is not a plain string:
// preProcessFile finds only literal specifiers, so such a module would be
// neither followed nor checked.
const computedImports = (text) => {
  const found = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      if (!argument || !ts.isStringLiteralLike(argument)) found.push(node.getStart());
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("out.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
  return found;
};

const problems = [];
const packages = [];
const done = new Set();
const queue = [path.posix.normalize(entry)];
while (queue.length > 0) {
  const rel = queue.shift();
  if (done.has(rel)) continue;
  done.add(rel);
  const full = path.join(root, rel);
  // root is already a real path, so any symlink on the way to the file, or a
  // name in a case the file does not have, makes its real path differ from
  // the joined one.
  let real;
  try {
    real = realpathSync.native(full);
  } catch (error) {
    problems.push(`${rel} could not be read: ${error.message}`);
    continue;
  }
  if (real !== full) {
    problems.push(`${rel} is reached through a symlink, or named in a case the file does not have; the archive is built only from regular files in the tree`);
    continue;
  }
  const text = readFileSync(full, "utf8");
  const result = ts.transpileModule(text, { compilerOptions: options, fileName: rel, reportDiagnostics: true });
  for (const diagnostic of result.diagnostics ?? []) {
    problems.push(`${rel}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`);
  }
  const target = path.join(out, rel.replace(/\.ts$/, ".js"));
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, result.outputText);

  for (const position of computedImports(result.outputText)) {
    problems.push(`${rel} has an import() whose module is not a string literal (offset ${position}); the archive carries only modules named literally, which this build can follow`);
  }
  for (const { fileName: specifier } of ts.preProcessFile(result.outputText, true, true).importedFiles) {
    if (specifier.startsWith("node:")) continue;
    if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
      packages.push({ file: rel, specifier, builtin: isBuiltin(specifier) });
      continue;
    }
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), specifier));
    const sourceFile = resolved.replace(/\.js$/, ".ts");
    if (resolved.endsWith(".node")) {
      problems.push(`${rel} loads ${specifier}, a native module; the archive must install on any platform`);
      continue;
    }
    if (resolved.startsWith("../") || !resolved.endsWith(".js") || !isFile(path.join(root, sourceFile))) {
      problems.push(`${rel} imports ${specifier}, which is not a .ts file inside the tree being built`);
      continue;
    }
    queue.push(sourceFile);
  }
}

process.stdout.write(`${JSON.stringify({ files: [...done].sort(), packages, problems })}\n`);
