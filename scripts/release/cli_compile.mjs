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
// which would be neither followed nor checked, code that could load one where
// this build cannot see it (moduleLoads below lists the forms: createRequire
// or process handed on, node:module beyond createRequire and isBuiltin,
// dlopen, eval, Function, node:vm, node:worker_threads), and any syntax
// error. A module named literally through a function from createRequire made
// for import.meta.url is followed and checked as an import is.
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

// Where a compiled file loads a module or runs code that ts.preProcessFile
// does not follow: preProcessFile finds only a literal specifier in import(),
// in a call of an identifier named `require`, and in import and export
// declarations. Returns {problems: [{position, text}], specifiers: [string]}:
// a problem for each form below, and the literal specifier of each load (and
// import()) it finds, which the caller checks as it checks an import.
//
// A loader is `require`, `module.require`, a call of createRequire's result
// (`createRequire(u)(x)`), or an identifier bound to that result
// (`const load = createRequire(u)`). A load whose module is not a string
// literal is refused, and so is `.resolve(x)` on a loader, or
// import.meta.resolve(x), with x not a string literal. A literal path given to
// a function from createRequire is resolved against the URL createRequire was
// given, so it is followed only when that URL is import.meta.url and refused
// otherwise.
//
// What the walk follows has to stay where it can see it, so it refuses:
// - createRequire (the name node:module exports, or the alias an import gives
//   it) anywhere but an import of it or the callee of a call, and its result
//   anywhere but a plain binding or a direct call, or a bound loader handed on
//   as a value;
// - node:module imported whole (default or namespace), re-exported, loaded by
//   import() or a loader, or any member of it but createRequire and
//   isBuiltin (its other members load modules too: _load, Module, register);
// - node:process imported whole, or its `default` member (the whole module
//   by name); process, globalThis or global used other than through a
//   property named in the source (`process.env`, `process["env"]`,
//   `const { env } = process`) or with typeof; dlopen, which loads a native
//   module, and getBuiltinModule, which hands out node:module and
//   node:process whole, named anywhere, as an identifier or a string
//   literal (`const { "dlopen": d } = process`, `import { "dlopen" as d }`);
// - eval and Function, named the same ways, and a function's constructor
//   (it compiles a string) reached by name: `.constructor`, the string
//   "constructor" anywhere (`["constructor"]`, `Reflect.get(f,
//   "constructor")`) or a destructured `constructor`. A name built at run
//   time (`f["construct" + "or"]`) is not caught; only refusing every
//   computed property would catch it;
// - node:vm, node:worker_threads, node:inspector and node:repl, which run
//   code given as a string or a file named at run time, and node:sqlite,
//   whose loadExtension loads a native library.
// Starting another program (node:child_process) loads nothing into the
// command, so it is not refused. Scopes are not tracked: a name is judged the
// same everywhere in the file, which can only refuse more. This is a check
// against loading a module the build did not follow, not a sandbox for code
// written to get past it; review keeps that out.
const MODULE_SPECIFIERS = new Set(["module"]);
const MODULE_MEMBERS = new Set(["createRequire", "isBuiltin"]);
const CODE_RUNNERS = new Set(["vm", "worker_threads", "inspector", "inspector/promises", "repl"]);
const NATIVE_LOADERS = new Set(["sqlite"]);
const GLOBAL_OBJECTS = new Set(["process", "globalThis", "global"]);
const CONSTRUCTOR_PROBLEM = "uses a function's constructor, which compiles code given as a string";
const REFUSED_NAMES = new Map([
  ["dlopen", "uses dlopen, which loads a native module"],
  ["getBuiltinModule", "uses getBuiltinModule, which hands out node:module and node:process whole"],
  ["eval", "uses eval, which runs code given as a string"],
  ["Function", "uses Function, which compiles code given as a string"],
]);
const bareName = (specifier) => (specifier.startsWith("node:") ? specifier.slice(5) : specifier);
const unwrap = (node) => (ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node);
const outer = (node) => (ts.isParenthesizedExpression(node.parent) ? outer(node.parent) : node);
const isCallee = (node) => {
  const self = outer(node);
  return ts.isCallExpression(self.parent) && self.parent.expression === self;
};
const propertyName = (node) => {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return undefined;
};
// An object literal written as the target of a destructuring assignment:
// `({ a: b } = x)`, `[{ a }] = x`, `for ({ a } of xs)`.
const isAssignmentTarget = (node) => {
  const self = outer(node);
  const parent = self.parent;
  if (ts.isBinaryExpression(parent)) return parent.left === self && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.initializer === self;
  if (ts.isPropertyAssignment(parent) && parent.initializer === self) return isAssignmentTarget(parent.parent);
  if (ts.isArrayLiteralExpression(parent)) return isAssignmentTarget(parent);
  if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) return isAssignmentTarget(parent.parent);
  return false;
};
// `constructor` taken out of a value by destructuring: `const { constructor:
// F } = f`, `const { constructor } = f`, `({ constructor: F } = f)`.
const destructuresConstructor = (node) => {
  if (!ts.isIdentifier(node) || node.text !== "constructor") return false;
  const parent = node.parent;
  if (ts.isBindingElement(parent)) return (parent.propertyName ?? parent.name) === node;
  if ((ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) && parent.name === node) {
    return isAssignmentTarget(parent.parent);
  }
  return false;
};
const isNamed = (node, name) => ts.isIdentifier(node) && node.text === name;
const isImportMeta = (node) => ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword;
const isImportMetaUrl = (node) => {
  const inner = node && unwrap(node);
  return Boolean(inner) && ts.isPropertyAccessExpression(inner) && inner.name.text === "url" && isImportMeta(unwrap(inner.expression));
};
// An identifier that names something being declared or a property, rather
// than reading a value: `x` in `const x`, `{ x: 1 }`, `a.x`, `import { x }`.
const isDeclaredName = (node) => {
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return false;
  return parent.name === node || parent.propertyName === node;
};
// `const { a, b: c } = x`, with no rest element and no computed name.
const namesEachProperty = (pattern) => ts.isObjectBindingPattern(pattern) && pattern.elements.every((element) => {
  const name = element.propertyName ?? element.name;
  return !element.dotDotDotToken && (ts.isIdentifier(name) || ts.isStringLiteralLike(name));
});
// A specifier the walk refuses to see loaded, and why; undefined when it may be.
const refusedSpecifier = (specifier) => {
  const name = bareName(specifier);
  if (CODE_RUNNERS.has(name)) return `loads ${specifier}, which runs code this build cannot follow`;
  if (NATIVE_LOADERS.has(name)) return `loads ${specifier}, which can load a native library`;
  if (MODULE_SPECIFIERS.has(name)) return `loads ${specifier} whole; only its createRequire and isBuiltin may be imported, by name`;
  if (name === "process") return `loads ${specifier} whole, which reaches dlopen; import its members by name`;
  return undefined;
};

const moduleLoads = (text) => {
  const file = ts.createSourceFile("out.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const problems = [];
  const specifiers = [];
  const seen = new Set();
  const refuse = (node, problem) => {
    const key = `${node.getStart()} ${problem}`;
    if (!seen.has(key)) problems.push({ position: node.getStart(), text: problem });
    seen.add(key);
  };
  const createRequireNames = new Set(["createRequire"]);
  const loaders = new Set();
  // Loaders bound, at least once, to createRequire given something other
  // than import.meta.url.
  const elsewhere = new Set();

  const isCreateRequireCall = (node) => {
    if (!ts.isCallExpression(node)) return false;
    const callee = unwrap(node.expression);
    return ts.isIdentifier(callee) && createRequireNames.has(callee.text);
  };
  // What a loader callee is, for the message, and whether a path it is given
  // resolves somewhere other than this file; undefined when it is no loader.
  const loaderOf = (callee) => {
    const node = unwrap(callee);
    if (isNamed(node, "require")) return { name: "require()", elsewhere: false };
    if (ts.isIdentifier(node) && loaders.has(node.text)) {
      return { name: `${node.text}(), a function from createRequire,`, elsewhere: elsewhere.has(node.text) };
    }
    if (isCreateRequireCall(node)) {
      return { name: "the function createRequire returns", elsewhere: !isImportMetaUrl(node.arguments[0]) };
    }
    if (propertyName(node) === "require" && isNamed(unwrap(node.expression), "module")) {
      return { name: "module.require()", elsewhere: false };
    }
    return undefined;
  };

  // First pass: the names createRequire goes by, and what its result is bound to.
  const bind = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)
        && MODULE_SPECIFIERS.has(bareName(node.moduleSpecifier.text))) {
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
    let name;
    let initializer;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      [name, initializer] = [node.name.text, unwrap(node.initializer)];
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && ts.isIdentifier(node.left)) {
      [name, initializer] = [node.left.text, unwrap(node.right)];
    }
    if (name && isCreateRequireCall(initializer)) {
      loaders.add(name);
      if (!isImportMetaUrl(initializer.arguments[0])) elsewhere.add(name);
    }
    ts.forEachChild(node, bindLoaders);
  };
  bindLoaders(file);

  const literalOrProblem = (call, what, load, resolvesElsewhere) => {
    const [argument] = call.arguments;
    if (!argument || !ts.isStringLiteralLike(argument)) {
      refuse(call, `loads a module through ${what} whose name is not a string literal`);
      return;
    }
    if (!load) return;
    if (resolvesElsewhere && /^(\.|\/|file:)/.test(argument.text)) {
      refuse(call, `loads ${argument.text} through ${what.replace(/,$/, "")} made for a URL other than import.meta.url, so the path is not resolved against this file`);
      return;
    }
    const refused = refusedSpecifier(argument.text);
    if (refused) refuse(call, refused);
    else specifiers.push(argument.text);
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      const name = bareName(specifier);
      const clause = node.importClause;
      if (CODE_RUNNERS.has(name) || NATIVE_LOADERS.has(name)) {
        refuse(node, refusedSpecifier(specifier));
      } else if ((MODULE_SPECIFIERS.has(name) || name === "process") && clause
          && (clause.name || (clause.namedBindings && !ts.isNamedImports(clause.namedBindings)))) {
        refuse(node, refusedSpecifier(specifier));
      } else if (name === "process" && clause?.namedBindings) {
        for (const element of clause.namedBindings.elements) {
          if ((element.propertyName ?? element.name).text === "default") {
            refuse(element, `imports default from ${specifier}, which is the module whole; import its members by name`);
          }
        }
      } else if (MODULE_SPECIFIERS.has(name) && clause?.namedBindings) {
        for (const element of clause.namedBindings.elements) {
          const member = (element.propertyName ?? element.name).text;
          if (!MODULE_MEMBERS.has(member)) {
            refuse(element, `imports ${member} from ${specifier}; only its createRequire and isBuiltin may be imported`);
          }
        }
      }
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)
        && refusedSpecifier(node.moduleSpecifier.text)) {
      refuse(node, `re-exports from ${node.moduleSpecifier.text}, which this build allows only to be imported by name`);
    }
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      const loader = loaderOf(callee);
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const [argument] = node.arguments;
        if (!argument || !ts.isStringLiteralLike(argument)) {
          refuse(node, "has an import() whose module is not a string literal");
        } else if (refusedSpecifier(argument.text)) {
          refuse(node, refusedSpecifier(argument.text));
        } else {
          specifiers.push(argument.text);
        }
      } else if (loader) {
        literalOrProblem(node, loader.name, true, loader.elsewhere);
      } else if (propertyName(callee) === "resolve") {
        const target = unwrap(callee.expression);
        const resolver = isImportMeta(target)
          ? "import.meta.resolve()"
          : loaderOf(target) && `the resolve() of ${loaderOf(target).name.replace(/,$/, "")}`;
        if (resolver) literalOrProblem(node, resolver, false, false);
      }
    }
    // Names refused wherever they appear, as an identifier or a string
    // literal: a property (`.dlopen`, `["dlopen"]`), a binding or import
    // specifier (`{ "dlopen": d }`, `import { "dlopen" as d }`), an argument.
    const named = ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? node.text : undefined;
    if (named !== undefined && REFUSED_NAMES.has(named)) refuse(node, REFUSED_NAMES.get(named));
    if ((ts.isPropertyAccessExpression(node) && node.name.text === "constructor")
        || (ts.isStringLiteralLike(node) && node.text === "constructor")
        || destructuresConstructor(node)) {
      refuse(node, CONSTRUCTOR_PROBLEM);
    }
    if (ts.isElementAccessExpression(node) && propertyName(node) === "createRequire") {
      refuse(node, "uses createRequire other than by calling it, so this build cannot follow what it loads");
    }
    // process, globalThis and global only through a property named in the
    // source: anything else (an alias, a computed property, an argument)
    // could reach dlopen or a loader where this walk cannot see it.
    const globalObject = (ts.isIdentifier(node) && GLOBAL_OBJECTS.has(node.text) && !isDeclaredName(node))
      || ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
        && GLOBAL_OBJECTS.has(propertyName(node) ?? ""));
    if (globalObject) {
      const self = outer(node);
      const parent = self.parent;
      const named = (ts.isPropertyAccessExpression(parent) && parent.expression === self)
        || (ts.isElementAccessExpression(parent) && parent.expression === self
          && ts.isStringLiteralLike(parent.argumentExpression))
        || ts.isTypeOfExpression(parent)
        || (ts.isVariableDeclaration(parent) && parent.initializer === self && namesEachProperty(parent.name));
      if (!named) {
        refuse(node, `uses ${node.getText()} other than through a property named in the source, so this build cannot follow what it reaches`);
      }
    }
    // createRequire anywhere but an import of it or a call, its result kept
    // anywhere but a plain binding or a direct call, or a bound loader handed
    // on as a value: this walk could not see what it loads.
    if (ts.isIdentifier(node) && createRequireNames.has(node.text)
        && !ts.isImportSpecifier(node.parent) && !isCallee(node)) {
      refuse(node, "uses createRequire other than by calling it, so this build cannot follow what it loads");
    }
    if (isCreateRequireCall(node)) {
      const parent = outer(node).parent;
      const bound = (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name))
        || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
          && ts.isIdentifier(parent.left));
      if (!bound && !isCallee(node)) {
        refuse(node, "keeps the function createRequire returns where this build cannot follow what it loads");
      }
    }
    if (ts.isIdentifier(node) && loaders.has(node.text)) {
      const parent = node.parent;
      const declared = (ts.isVariableDeclaration(parent) && parent.name === node)
        || (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken);
      const used = isCallee(node)
        || (ts.isPropertyAccessExpression(outer(node).parent) && outer(node).parent.expression === outer(node)
          && outer(node).parent.name.text === "resolve");
      if (!declared && !used) {
        refuse(node, `hands on ${node.text}, a function from createRequire, where this build cannot follow what it loads`);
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
