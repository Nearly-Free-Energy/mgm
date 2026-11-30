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
// a regular file) or named in a case the file does not have, a module loaded
// by a name that is not a string literal (through import(), require(),
// module.require(), a function from createRequire, or their resolve()),
// which would be neither followed nor checked, a use of process.dlopen, and
// any syntax error. A module named literally through a function from
// createRequire is followed and checked as an import is.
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

// Where a compiled file loads a module by a call that ts.preProcessFile does
// not follow: preProcessFile finds only a literal specifier in import(), in
// a call of an identifier named `require`, and in import and export
// declarations. Returns {problems: [{position, text}], specifiers: [string]}:
// a problem for each such call whose module is not a string literal, for any
// use of process.dlopen, and for a function from createRequire kept where
// this walk cannot follow it; and the literal specifier of each load (and
// import()) it finds, which the caller checks as it checks an import.
//
// A loader is `require`, `module.require`, a call of createRequire's result
// (`createRequire(u)(x)`), or an identifier bound to that result
// (`const load = createRequire(u)`). createRequire is the name node:module
// exports, any alias an import of node:module gives it, or a property of
// that name on any object (`mod.createRequire`). `.resolve` on a loader, and
// import.meta.resolve, only resolve, so a literal argument passes whatever it
// names; a computed one is refused all the same. Scopes are not tracked: an
// identifier bound to createRequire's result anywhere in the file is a loader
// everywhere in it, which can only refuse more.
const MODULE_SPECIFIERS = new Set(["node:module", "module"]);
const unwrap = (node) => (ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node);
const propertyName = (node) => {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return undefined;
};
const isNamed = (node, name) => ts.isIdentifier(node) && node.text === name;

const moduleLoads = (text) => {
  const file = ts.createSourceFile("out.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const problems = [];
  const specifiers = [];
  const createRequireNames = new Set(["createRequire"]);
  const loaders = new Set();

  const isCreateRequire = (callee) => {
    const node = unwrap(callee);
    return (ts.isIdentifier(node) && createRequireNames.has(node.text)) || propertyName(node) === "createRequire";
  };
  const isCreateRequireCall = (node) => ts.isCallExpression(node) && isCreateRequire(node.expression);
  // What a loader callee is, for the message; undefined when it is none.
  const loaderName = (callee) => {
    const node = unwrap(callee);
    if (isNamed(node, "require")) return "require()";
    if (ts.isIdentifier(node) && loaders.has(node.text)) return `${node.text}(), a function from createRequire,`;
    if (isCreateRequireCall(node)) return "the function createRequire returns";
    if (propertyName(node) === "require" && isNamed(unwrap(node.expression), "module")) return "module.require()";
    return undefined;
  };
  const isProcess = (node) => {
    const inner = unwrap(node);
    return isNamed(inner, "process") || propertyName(inner) === "process";
  };

  // First pass: the names createRequire goes by, and what its result is bound to.
  const bind = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)
        && MODULE_SPECIFIERS.has(node.moduleSpecifier.text)) {
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        for (const element of named.elements) {
          if ((element.propertyName ?? element.name).text === "createRequire") createRequireNames.add(element.name.text);
        }
      }
    }
    ts.forEachChild(node, bind);
  };
  bind(file);
  const bindLoaders = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
        && isCreateRequireCall(unwrap(node.initializer))) {
      loaders.add(node.name.text);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && ts.isIdentifier(node.left) && isCreateRequireCall(unwrap(node.right))) {
      loaders.add(node.left.text);
    }
    ts.forEachChild(node, bindLoaders);
  };
  bindLoaders(file);

  const literalOrProblem = (call, what, load) => {
    const [argument] = call.arguments;
    if (argument && ts.isStringLiteralLike(argument)) {
      if (load) specifiers.push(argument.text);
      return;
    }
    problems.push({
      position: call.getStart(),
      text: `loads a module through ${what} whose name is not a string literal`,
    });
  };

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      const loader = loaderName(callee);
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const [argument] = node.arguments;
        if (argument && ts.isStringLiteralLike(argument)) specifiers.push(argument.text);
        else problems.push({ position: node.getStart(), text: "has an import() whose module is not a string literal" });
      } else if (loader) {
        literalOrProblem(node, loader, true);
      } else if (propertyName(callee) === "resolve") {
        const target = unwrap(callee.expression);
        const resolver = ts.isMetaProperty(target) && target.keywordToken === ts.SyntaxKind.ImportKeyword
          ? "import.meta.resolve()"
          : loaderName(target) && `the resolve() of ${loaderName(target).replace(/,$/, "")}`;
        if (resolver) literalOrProblem(node, resolver, false);
      }
    }
    // process.dlopen loads a native module, whatever it is given.
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
        && propertyName(node) === "dlopen" && isProcess(node.expression)) {
      problems.push({ position: node.getStart(), text: "uses process.dlopen, which loads a native module" });
    }
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer
        && isProcess(node.initializer)) {
      for (const element of node.name.elements) {
        const name = element.propertyName ?? element.name;
        if ((ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && name.text === "dlopen") {
          problems.push({ position: element.getStart(), text: "uses process.dlopen, which loads a native module" });
        }
      }
    }
    // createRequire's result kept anywhere but a plain binding or a direct
    // call, or a bound loader handed on as a value: this walk could not see
    // what it loads.
    if (isCreateRequireCall(node)) {
      const parent = node.parent.kind === ts.SyntaxKind.ParenthesizedExpression ? node.parent.parent : node.parent;
      const bound = (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name))
        || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
          && ts.isIdentifier(parent.left));
      const called = ts.isCallExpression(parent) && unwrap(parent.expression) === node;
      if (!bound && !called) {
        problems.push({ position: node.getStart(), text: "keeps the function createRequire returns where this build cannot follow what it loads" });
      }
    }
    if (ts.isIdentifier(node) && loaders.has(node.text)) {
      const parent = node.parent;
      const declared = (ts.isVariableDeclaration(parent) && parent.name === node)
        || (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken);
      const used = (ts.isCallExpression(parent) && parent.expression === node)
        || (ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === "resolve");
      if (!declared && !used) {
        problems.push({ position: node.getStart(), text: `hands on ${node.text}, a function from createRequire, where this build cannot follow what it loads` });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { problems, specifiers };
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

  const loads = moduleLoads(result.outputText);
  for (const { position, text: problem } of loads.problems) {
    problems.push(`${rel} ${problem} (offset ${position}); the archive carries only modules named literally, which this build can follow, and no native module`);
  }
  const specifiers = new Set([
    ...ts.preProcessFile(result.outputText, true, true).importedFiles.map(({ fileName }) => fileName),
    ...loads.specifiers,
  ]);
  for (const specifier of specifiers) {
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
