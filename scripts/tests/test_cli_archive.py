"""Tests for the mgm command line's release archive: scripts/release/
cli_archive.py, cli_compile.mjs, the archive's part of third_party_notices.py
and build-deploy-asset.sh, and what .github/workflows/release.yml lists for it.

The archive builder runs against a small synthetic tree shaped like this
repository's (packages/mgm-cli and an app module it imports) and against the
repository itself. It needs node, npm and the TypeScript the repository's
lockfile installs (npm ci), and no network: its install check runs with the
registry out of reach.
"""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[2]
RELEASE_DIR = REPO / "scripts" / "release"
BUILDER = RELEASE_DIR / "cli_archive.py"
NOTICES = RELEASE_DIR / "third_party_notices.py"
SCRIPT = RELEASE_DIR / "build-deploy-asset.sh"
WORKFLOW = REPO / ".github" / "workflows" / "release.yml"
BOUNDARY_TEST = REPO / "packages" / "mgm-cli" / "src" / "__tests__" / "boundary.test.ts"
VERSION_SOURCE = REPO / "packages" / "mgm-cli" / "src" / "version.ts"
TYPESCRIPT = REPO / "node_modules" / "typescript"
COMMIT = "0123456789abcdef0123456789abcdef01234567"
MTIME = 1_760_000_000
REQUIRE_TOOLS = os.environ.get("MGM_TEST_REQUIRE_TOOLS") == "1"


def needs_builder_tools(test):
    """Skips a test without node, npm or the installed TypeScript, unless the run requires them."""
    missing = [tool for tool in ("node", "npm") if not shutil.which(tool)]
    if not TYPESCRIPT.is_dir():
        missing.append("node_modules/typescript (run npm ci)")
    return unittest.skipIf(bool(missing) and not REQUIRE_TOOLS, f"not installed: {', '.join(missing)}")(test)


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


MGM_TS = """#!/usr/bin/env node
import { cliVersion } from "./version.ts";
import { GREETING } from "../../../src/lib/shared.ts";
import type { Answer } from "../../../src/lib/types-only.ts";

const answer: Answer = { text: GREETING };
process.stdout.write(process.argv[2] === "--version" ? `${cliVersion(import.meta.url)}\\n` : `${answer.text}\\n`);
"""


def make_source(root, package=None, mgm=MGM_TS):
    """A tree shaped like the repository's, with the CLI's real version reader."""
    write(root / "package.json", json.dumps({"name": "mgm", "private": True}))
    (root / "node_modules").mkdir()
    os.symlink(TYPESCRIPT, root / "node_modules" / "typescript")
    write(root / "LICENSE", "Eclipse Public License - v 2.0\n")
    write(root / "NOTICE", "Notices for MGM\n")
    cli = root / "packages" / "mgm-cli"
    data = {
        "name": "mgm-cli", "version": "0.0.0-dev", "private": True, "license": "EPL-2.0",
        "type": "module", "bin": {"mgm": "src/mgm.ts"}, "engines": {"node": ">=24 <25"},
    }
    data.update(package or {})
    write(cli / "package.json", json.dumps(data, indent=2))
    write(cli / "README.md", "# mgm\n")
    write(cli / "src" / "mgm.ts", mgm)
    shutil.copyfile(VERSION_SOURCE, cli / "src" / "version.ts")
    write(cli / "src" / "__tests__" / "mgm.test.ts", 'import { it } from "vitest";\n')
    write(root / "src" / "lib" / "shared.ts", 'export const GREETING: string = "hello";\n')
    write(root / "src" / "lib" / "types-only.ts", "export type Answer = { text: string };\n")


def load_builder():
    spec = importlib.util.spec_from_file_location("cli_archive", BUILDER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class BuilderTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="mgm-cli-archive-test."))
        self.addCleanup(shutil.rmtree, self.tmp)
        self.source = self.tmp / "source"

    def build(self, name="mgm-cli-v0.0.99.tgz", version="v0.0.99", source=None, extra=()):
        archive = self.tmp / name
        result = subprocess.run(
            [sys.executable, "-I", str(BUILDER), str(source or self.source), str(archive),
             "--version", version, "--mtime", str(MTIME), *extra],
            capture_output=True, text=True, timeout=300,
        )
        return result, archive

    def assert_refused(self, message):
        result, archive = self.build()
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn(message, result.stderr)
        self.assertFalse(archive.exists())
        self.assertFalse(archive.with_name(archive.name + ".sha256").exists())

    @needs_builder_tools
    def test_makes_the_archive_and_its_sha256(self):
        make_source(self.source)
        info = self.tmp / "build-info.json"
        info.write_text(json.dumps({"asset": "mgm-vercel-output-v0.0.99.tar.gz"}))
        result, archive = self.build(extra=["--info", str(info)])
        self.assertEqual(result.returncode, 0, result.stderr)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        self.assertEqual(result.stdout.strip(), digest)
        self.assertEqual((self.tmp / "mgm-cli-v0.0.99.tgz.sha256").read_text(), f"{digest}  mgm-cli-v0.0.99.tgz\n")
        self.assertEqual(json.loads(info.read_text())["cli"],
                         {"archive": "mgm-cli-v0.0.99.tgz", "sha256": digest, "version": "0.0.99"})

        with tarfile.open(archive) as tar:
            members = {m.name: m for m in tar.getmembers()}
            package = json.load(tar.extractfile("package/package.json"))
        self.assertEqual(package["version"], "0.0.99")
        self.assertEqual(package["bin"], {"mgm": "dist/packages/mgm-cli/src/mgm.js"})
        files = sorted(name for name, m in members.items() if m.isfile())
        # The modules the command loads, at the sources' paths; not the
        # type-only module, the test or the sources themselves.
        self.assertEqual(files, [
            "package/LICENSE", "package/NOTICE", "package/README.md",
            "package/dist/packages/mgm-cli/src/mgm.js", "package/dist/packages/mgm-cli/src/version.js",
            "package/dist/src/lib/shared.js", "package/package.json",
        ])
        for name, member in members.items():
            with self.subTest(name):
                self.assertTrue(name.startswith("package/"))
                self.assertTrue(member.isfile() or member.isdir())
                self.assertEqual((member.uid, member.gid, member.uname, member.gname, member.mtime), (0, 0, "", "", MTIME))
        self.assertEqual(members["package/dist/packages/mgm-cli/src/mgm.js"].mode, 0o755)
        self.assertEqual(members["package/dist/src/lib/shared.js"].mode, 0o644)

    @needs_builder_tools
    def test_the_same_tree_packs_to_the_same_bytes(self):
        make_source(self.source)
        first, a = self.build(name="mgm-cli-v0.0.99.tgz")
        (self.tmp / "again").mkdir()
        second, b = self.build(name="again/mgm-cli-v0.0.99.tgz")
        self.assertEqual((first.returncode, second.returncode), (0, 0), first.stderr + second.stderr)
        self.assertEqual(a.read_bytes(), b.read_bytes())

    @needs_builder_tools
    def test_builds_this_repositorys_cli(self):
        result, archive = self.build(source=REPO)
        self.assertEqual(result.returncode, 0, result.stderr)
        with tarfile.open(archive) as tar:
            names = set(tar.getnames())
        self.assertIn("package/dist/packages/mgm-cli/src/mgm.js", names)
        self.assertIn("package/dist/src/lib/gui/contract.js", names)

    @needs_builder_tools
    def test_refuses_an_import_of_a_package_it_does_not_carry(self):
        make_source(self.source, mgm='import pad from "left-pad";\nconsole.log(pad);\n')
        self.assert_refused("imports 'left-pad', a package the archive does not carry")

    @needs_builder_tools
    def test_refuses_a_built_in_named_without_node_prefix(self):
        make_source(self.source, mgm='import { readFileSync } from "fs";\nconsole.log(readFileSync);\n')
        self.assert_refused("write node:fs for the Node.js built-in")

    @needs_builder_tools
    def test_refuses_a_declared_dependency(self):
        cases = [
            ("dependencies", {"left-pad": "1.3.0"}),
            ("optionalDependencies", {"left-pad": "1.3.0"}),
            ("peerDependencies", {"left-pad": "1.3.0"}),
            ("bundleDependencies", ["left-pad"]),
            ("bundledDependencies", ["left-pad"]),
        ]
        for field, value in cases:
            with self.subTest(field):
                shutil.rmtree(self.source, ignore_errors=True)
                make_source(self.source, package={field: value})
                self.assert_refused(f"declares {field} (left-pad)")

    @needs_builder_tools
    def test_refuses_a_native_module(self):
        cases = [
            ({"scripts": {"install": "node-gyp rebuild"}}, MGM_TS, "has an install script (install)"),
            ({"scripts": {"postinstall": "node build.js"}}, MGM_TS, "has an install script (postinstall)"),
            ({"gypfile": True}, MGM_TS, "sets gypfile"),
            ({}, 'import { createRequire } from "node:module";\n'
                 'const require = createRequire(import.meta.url);\nrequire("./addon.node");\n',
             "loads ./addon.node, a native module"),
        ]
        for package, mgm, message in cases:
            with self.subTest(message):
                shutil.rmtree(self.source, ignore_errors=True)
                make_source(self.source, package=package, mgm=mgm)
                self.assert_refused(message)

    @needs_builder_tools
    def test_refuses_a_native_file_in_the_source_package_that_would_not_ship(self):
        for rel in ("packages/mgm-cli/build/addon.node", "packages/mgm-cli/binding.gyp"):
            with self.subTest(rel):
                shutil.rmtree(self.source, ignore_errors=True)
                make_source(self.source)
                write(self.source / rel, "")
                self.assert_refused(f"{rel} is a native module or builds one")

    @needs_builder_tools
    def test_refuses_an_import_whose_module_is_computed(self):
        make_source(self.source, mgm='const name = "./version.ts";\nawait import(name);\n')
        self.assert_refused("has an import() whose module is not a string literal")

    @needs_builder_tools
    def test_refuses_a_module_loaded_by_a_computed_name(self):
        cr = 'import { createRequire } from "node:module";\n'
        cases = [
            ("require", 'const name = process.env.X ?? "left-pad";\nrequire(name);\n',
             "loads a module through require() whose name"),
            ("bound createRequire", cr + 'const load = createRequire(import.meta.url);\n'
                                         'load(process.env.X ?? "mgm-keychain");\n',
             "loads a module through load(), a function from createRequire, whose name"),
            ("assigned createRequire", cr + 'let load;\nload = createRequire(import.meta.url);\n'
                                            'load(process.env.X);\n',
             "loads a module through load(), a function from createRequire, whose name"),
            ("direct createRequire", cr + 'createRequire(import.meta.url)(process.env.X);\n',
             "loads a module through the function createRequire returns whose name"),
            ("aliased createRequire", 'import { createRequire as cr } from "node:module";\n'
                                      'cr(import.meta.url)(process.env.X);\n',
             "loads a module through the function createRequire returns whose name"),
            ("namespace createRequire", 'import * as m from "node:module";\n'
                                        'const load = m.createRequire(import.meta.url);\nload(process.env.X);\n',
             "loads node:module whole; only its createRequire and isBuiltin may be imported"),
            ("module.require", 'module.require(process.env.X);\n',
             "loads a module through module.require() whose name"),
            ("require.resolve", 'require.resolve(process.env.X);\n',
             "loads a module through the resolve() of require() whose name"),
            ("import.meta.resolve", 'import.meta.resolve(process.env.X);\n',
             "loads a module through import.meta.resolve() whose name"),
            ("createRequire kept elsewhere", cr + 'const loaders = { load: createRequire(import.meta.url) };\n'
                                                  'loaders.load(process.env.X);\n',
             "keeps the function createRequire returns where this build cannot follow"),
            ("loader handed on", cr + 'const load = createRequire(import.meta.url);\nconst again = load;\n'
                                      'again(process.env.X);\n',
             "hands on load, a function from createRequire"),
            ("process.dlopen", 'process.dlopen({ exports: {} }, "/tmp/addon.node");\n',
             "uses dlopen, which loads a native module"),
            ("process['dlopen']", 'process["dlopen"]({ exports: {} }, "/tmp/addon.node");\n',
             "uses dlopen, which loads a native module"),
            ("destructured dlopen", 'const { dlopen } = process;\ndlopen({ exports: {} }, "x");\n',
             "uses dlopen, which loads a native module"),
        ]
        for name, mgm, message in cases:
            with self.subTest(name):
                shutil.rmtree(self.source, ignore_errors=True)
                make_source(self.source, mgm=mgm)
                self.assert_refused(message)

    @needs_builder_tools
    def test_refuses_code_that_could_load_a_module_where_the_build_cannot_see_it(self):
        cr = 'import { createRequire } from "node:module";\n'
        handed_on = "uses createRequire other than by calling it"
        cases = [
            ("createRequire bound to a name", cr + 'const f = createRequire;\nf(import.meta.url)(process.env.X);\n',
             handed_on),
            ("literal through createRequire bound to a name",
             cr + 'const f = createRequire;\nf(import.meta.url)("left-pad");\n', handed_on),
            ("createRequire.call", cr + 'createRequire.call(null, import.meta.url)(process.env.X);\n', handed_on),
            ("createRequire destructured", 'const { createRequire: cr } = await import("node:module");\n'
                                           'cr(import.meta.url)(process.env.X);\n', handed_on),
            ("createRequire exported", cr + "export { createRequire };\n", handed_on),
            ("createRequire re-exported", 'export { createRequire as cr } from "node:module";\n',
             "re-exports from node:module"),
            ("node:module default", 'import M from "node:module";\nM._load(process.env.X);\n',
             "loads node:module whole"),
            ("node:module Module", 'import { Module } from "node:module";\nModule._load(process.env.X);\n',
             "imports Module from node:module; only its createRequire and isBuiltin may be imported"),
            ("node:module register", 'import { register } from "node:module";\n'
                                     'register(process.env.X, import.meta.url);\n',
             "imports register from node:module"),
            ("dlopen from node:process", 'import { dlopen } from "node:process";\ndlopen({ exports: {} }, "x");\n',
             "uses dlopen, which loads a native module"),
            ("node:process default", 'import p from "node:process";\np.env.X;\n',
             "loads node:process whole"),
            ("process aliased", 'const p = process;\np.env.X;\n', "uses process other than through a property"),
            ("process computed", 'process["dl" + "open"];\n', "uses process other than through a property"),
            ("globalThis computed", 'globalThis["pro" + "cess"];\n', "uses globalThis other than through a property"),
            ("getBuiltinModule", 'process.getBuiltinModule("process").env.X;\n', "uses getBuiltinModule"),
            ("eval", 'eval("import(process.env.X)");\n', "uses eval, which runs code given as a string"),
            ("Function", 'new Function("s", "return import(s)")(process.env.X);\n', "uses Function"),
            ("a function's constructor", '(async () => {}).constructor("return import(process.env.X)");\n',
             "uses a function's constructor"),
            ("dlopen destructured by a string", 'const { "dlopen": d } = process;\nd({ exports: {} }, "x");\n',
             "uses dlopen, which loads a native module"),
            ("getBuiltinModule destructured by a string",
             'const { "getBuiltinModule": g } = process;\ng("node:module");\n', "uses getBuiltinModule"),
            ("dlopen imported by a string", 'import { "dlopen" as d } from "node:process";\nd({ exports: {} }, "x");\n',
             "uses dlopen, which loads a native module"),
            ("getBuiltinModule imported by a string",
             'import { "getBuiltinModule" as g } from "node:process";\ng("node:module");\n', "uses getBuiltinModule"),
            ("node:process default by name", 'import { default as p } from "node:process";\np["dl" + "open"];\n',
             "imports default from node:process"),
            ("constructor destructured", 'const { constructor: F } = () => {};\nF("return 1")();\n',
             "uses a function's constructor"),
            ("constructor destructured in an assignment",
             'let F: any;\n({ constructor: F } = () => {});\nF("return 1")();\n', "uses a function's constructor"),
            ("constructor named by a string", 'Reflect.get(() => {}, "constructor")("return 1")();\n',
             "uses a function's constructor"),
            ("node:sqlite", 'import { DatabaseSync } from "node:sqlite";\n'
                            'new DatabaseSync(":memory:", { allowExtension: true }).loadExtension(process.env.X!);\n',
             "loads node:sqlite, which can load a native library"),
            ("node:vm", 'import { runInThisContext } from "node:vm";\nrunInThisContext("1");\n',
             "loads node:vm, which runs code this build cannot follow"),
            ("node:worker_threads", 'import { Worker } from "node:worker_threads";\nnew Worker(process.env.X!);\n',
             "loads node:worker_threads, which runs code this build cannot follow"),
            ("path through createRequire made elsewhere",
             cr + 'import { homedir } from "node:os";\nconst load = createRequire(homedir() + "/");\n'
                  'load("../../../src/lib/shared.js");\n',
             "made for a URL other than import.meta.url"),
        ]
        for name, mgm, message in cases:
            with self.subTest(name):
                shutil.rmtree(self.source, ignore_errors=True)
                make_source(self.source, mgm=mgm)
                self.assert_refused(message)

    @needs_builder_tools
    def test_builds_the_allowed_uses_of_process_and_node_module(self):
        mgm = MGM_TS.replace(
            'import type { Answer }',
            'import { isBuiltin } from "node:module";\n'
            'import { argv } from "node:process";\n'
            'const { env } = process;\n'
            'if (typeof process !== "object" || !isBuiltin("fs") || !env || !argv) throw new Error("no");\n'
            'import type { Answer }',
        )
        make_source(self.source, mgm=mgm)
        result, _ = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)

    @needs_builder_tools
    def test_refuses_a_package_named_literally_through_a_function_from_create_require(self):
        make_source(self.source, mgm='import { createRequire } from "node:module";\n'
                                     'const load = createRequire(import.meta.url);\nload("left-pad");\n')
        self.assert_refused("imports 'left-pad', a package the archive does not carry")

    @needs_builder_tools
    def test_ships_a_module_of_its_own_required_literally(self):
        # A function from createRequire given a literal relative path inside
        # the tree is followed and shipped like an import, and runs installed.
        mgm = MGM_TS.replace(
            'import type { Answer }',
            'import { createRequire } from "node:module";\n'
            'const load = createRequire(import.meta.url);\n'
            'const shared = load("../../../src/lib/required.js");\n'
            'import type { Answer }',
        ).replace("{ text: GREETING }", "{ text: GREETING + shared.SUFFIX }")
        make_source(self.source, mgm=mgm)
        write(self.source / "src" / "lib" / "required.ts", 'export const SUFFIX: string = "!";\n')
        result, archive = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        with tarfile.open(archive) as tar:
            self.assertIn("package/dist/src/lib/required.js", tar.getnames())

    def test_stages_only_the_listed_package_fields(self):
        builder = load_builder()
        source = {
            "name": "mgm-cli", "version": "0.0.0-dev", "private": True, "description": "d",
            "license": "EPL-2.0", "type": "module", "bin": {"mgm": "src/mgm.ts"},
            "engines": {"node": ">=24 <25"},
            "scripts": {"test": "vitest"}, "devDependencies": {"vitest": "1"}, "workspaces": ["x"],
            "files": ["src"], "main": "src/other.ts", "exports": "./src/other.ts",
        }
        staged = builder.staged_package(source, "0.0.99", "dist/packages/mgm-cli/src/mgm.js")
        self.assertEqual(staged, {
            "name": "mgm-cli", "version": "0.0.99", "private": True, "description": "d",
            "license": "EPL-2.0", "type": "module", "bin": {"mgm": "dist/packages/mgm-cli/src/mgm.js"},
            "engines": {"node": ">=24 <25"},
        })

    @needs_builder_tools
    def test_the_archive_ships_no_stray_package_field(self):
        make_source(self.source, package={"scripts": {"test": "vitest"}, "devDependencies": {"vitest": "1"},
                                          "workspaces": ["x"]})
        result, archive = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        with tarfile.open(archive) as tar:
            package = json.load(tar.extractfile("package/package.json"))
        self.assertEqual(sorted(package), sorted(["name", "version", "private", "license", "type", "bin", "engines"]))

    @needs_builder_tools
    def test_refuses_a_module_named_in_the_wrong_case(self):
        make_source(self.source)
        probe = self.source / "CASE-PROBE"
        probe.write_text("")
        insensitive = (self.source / "case-probe").exists()
        if not insensitive:
            # On a case-sensitive filesystem the wrong-case name finds no file.
            message = "which is not a .ts file inside the tree being built"
        else:
            message = "named in a case the file does not have"
        mgm = (self.source / "packages" / "mgm-cli" / "src" / "mgm.ts")
        mgm.write_text(mgm.read_text().replace('"./version.ts"', '"./Version.ts"'))
        self.assert_refused(message)

    def test_refuses_native_files_and_install_scripts_in_a_bundled_package(self):
        # The tree check, on a staged package with a node_modules directory as
        # bundling would leave it. A bundled package may declare dependencies.
        builder = load_builder()
        stage = self.tmp / "package"
        write(stage / "package.json", json.dumps({"name": "mgm-cli", "version": "0.0.99"}))
        write(stage / "node_modules" / "addon" / "package.json",
              json.dumps({"name": "addon", "dependencies": {"x": "1"}, "scripts": {"preinstall": "x"}}))
        write(stage / "node_modules" / "addon" / "build" / "addon.node", "\x7fELF")
        write(stage / "node_modules" / "gyp" / "binding.gyp", "{}")
        problems = "\n".join(builder.tree_problems(stage))
        self.assertIn("node_modules/addon/build/addon.node is a native module", problems)
        self.assertIn("node_modules/gyp/binding.gyp builds a native module", problems)
        self.assertIn("node_modules/addon/package.json has an install script (preinstall)", problems)
        self.assertNotIn("declares dependencies", problems)

    @needs_builder_tools
    def test_refuses_a_cli_that_prints_another_version(self):
        make_source(self.source, mgm='#!/usr/bin/env node\nprocess.stdout.write("1.2.3\\n");\n')
        self.assert_refused("printed '1.2.3', not the release's '0.0.99'")

    @needs_builder_tools
    def test_refuses_a_module_outside_the_tree(self):
        make_source(self.source, mgm='import { x } from "../../../../elsewhere.ts";\nconsole.log(x);\n')
        self.assert_refused("which is not a .ts file inside the tree being built")

    @needs_builder_tools
    def test_refuses_a_module_reached_through_a_symlink(self):
        make_source(self.source)
        outside = self.tmp / "outside.ts"
        outside.write_text('export const GREETING: string = "from outside";\n')
        shared = self.source / "src" / "lib" / "shared.ts"
        shared.unlink()
        os.symlink(outside, shared)
        self.assert_refused("src/lib/shared.ts is reached through a symlink")

    @needs_builder_tools
    def test_refuses_a_symlinked_readme_licence_or_notice(self):
        for rel in ("packages/mgm-cli/README.md", "LICENSE", "NOTICE"):
            with self.subTest(rel):
                shutil.rmtree(self.source, ignore_errors=True)
                make_source(self.source)
                outside = self.tmp / "outside.txt"
                outside.write_text("not from the tree\n")
                (self.source / rel).unlink()
                os.symlink(outside, self.source / rel)
                self.assert_refused(f"{rel} is a symlink")

    @needs_builder_tools
    def test_refuses_a_packed_package_json_with_another_version(self):
        # The version is read back from the packed archive, so a staging step
        # that wrote another version is caught before the install check.
        make_source(self.source)
        builder = load_builder()
        staged = builder.staged_package
        builder.staged_package = lambda data, version, bin_path: staged(data, "1.2.3", bin_path)
        work = self.tmp / "work"
        work.mkdir()
        archive = self.tmp / "mgm-cli-v0.0.99.tgz"
        with self.assertRaises(builder.Refused) as refused:
            builder.build(self.source, archive, "v0.0.99", MTIME, work)
        self.assertIn("carries version '1.2.3', not the release's '0.0.99'", "\n".join(refused.exception.args[0]))
        self.assertFalse(archive.exists())

    def test_usage_errors(self):
        make_source(self.source)
        for version in ("0.0.99", "v0.0.99;id", "v01.0.0", "latest"):
            with self.subTest(version):
                result, archive = self.build(version=version)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertFalse(archive.exists())

    def test_never_replaces_an_archive_or_its_checksum(self):
        make_source(self.source)
        for name in ("mgm-cli-v0.0.99.tgz", "mgm-cli-v0.0.99.tgz.sha256"):
            with self.subTest(name):
                existing = self.tmp / name
                existing.write_text("published")
                result, _ = self.build()
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn("already exists", result.stderr)
                self.assertEqual(existing.read_text(), "published")
                existing.unlink()


def cli_archive_bytes(packages):
    """An archive shaped like cli_archive.py's, with the given node_modules packages."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
        files = {"package/package.json": json.dumps({"name": "mgm-cli", "version": "0.0.1"})}
        for path, (data, licence) in packages.items():
            files[f"package/node_modules/{path}/package.json"] = json.dumps(data)
            if licence:
                files[f"package/node_modules/{path}/LICENSE"] = licence
        for name, text in sorted(files.items()):
            raw = text.encode()
            info = tarfile.TarInfo(name)
            info.size = len(raw)
            tar.addfile(info, io.BytesIO(raw))
    return buffer.getvalue()


class NoticesTest(unittest.TestCase):
    """The CLI archive's part of the one notices file."""

    def setUp(self):
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        self.addCleanup(sys.path.remove, str(Path(__file__).resolve().parent))
        from test_build_deploy_asset import make_notices_fixture
        self.tmp = Path(tempfile.mkdtemp(prefix="mgm-cli-notices-test."))
        self.addCleanup(shutil.rmtree, self.tmp)
        self.output, self.project, self.supplement = make_notices_fixture(self.tmp)

    def write(self, archive_bytes):
        archive = self.tmp / "mgm-cli-v0.0.1.tgz"
        archive.write_bytes(archive_bytes)
        notices = self.tmp / "notices.txt"
        result = subprocess.run(
            [sys.executable, "-I", str(NOTICES), str(self.output), str(notices),
             "--project", str(self.project), "--asset", "mgm-vercel-output-v0.0.1.tar.gz",
             "--version", "v0.0.1", "--commit", COMMIT, "--supplement", str(self.supplement),
             "--cli-archive", str(archive)],
            capture_output=True, text=True, timeout=60,
        )
        return result, notices

    def test_says_when_the_archive_holds_no_package(self):
        result, notices = self.write(cli_archive_bytes({}))
        self.assertEqual(result.returncode, 0, result.stderr)
        text = " ".join(notices.read_text().split())
        self.assertIn("mgm-cli-v0.0.1.tgz, the command line built from the same commit, holds no third-party "
                      "package.", text)
        self.assertNotIn("(in mgm-cli-v0.0.1.tgz)", text)

    def test_lists_each_package_in_the_archive_with_its_licence_text(self):
        result, notices = self.write(cli_archive_bytes({
            "left-pad": ({"name": "left-pad", "version": "1.3.0", "license": "WTFPL"}, "left-pad licence text"),
            "@scope/thing": ({"name": "@scope/thing", "version": "2.0.0", "license": "MIT"}, "thing licence text"),
            "@scope/thing/node_modules/inner": ({"name": "inner", "version": "0.1.0", "license": "ISC"}, None),
        }))
        self.assertEqual(result.returncode, 0, result.stderr)
        text = notices.read_text()
        self.assertIn("holds 3 of the packages below", " ".join(text.split()))
        for label in ("left-pad 1.3.0 (in mgm-cli-v0.0.1.tgz)", "@scope/thing 2.0.0 (in mgm-cli-v0.0.1.tgz)",
                      "inner 0.1.0 (in mgm-cli-v0.0.1.tgz)"):
            self.assertIn(label, text)
        self.assertIn("left-pad licence text", text)
        self.assertIn("thing licence text", text)
        self.assertIn("  Licence: WTFPL", text)

    def test_counts_a_package_held_twice_once(self):
        result, notices = self.write(cli_archive_bytes({
            "a": ({"name": "a", "version": "1.0.0", "license": "MIT"}, None),
            "b": ({"name": "b", "version": "1.0.0", "license": "MIT"}, None),
            "b/node_modules/a": ({"name": "a", "version": "1.0.0", "license": "MIT"}, None),
        }))
        self.assertEqual(result.returncode, 0, result.stderr)
        text = notices.read_text()
        self.assertIn("holds 2 of the packages below", " ".join(text.split()))
        self.assertEqual(text.count("a 1.0.0 (in mgm-cli-v0.0.1.tgz)"), 1)

    def test_refuses_an_archive_it_cannot_read(self):
        result, _ = self.write(b"not a tarball")
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn("mgm-cli-v0.0.1.tgz: unreadable", result.stderr)


def workflow_paths(text):
    """The pull_request paths of the Release workflow, in order."""
    lines = text.splitlines()
    start = lines.index("  pull_request:")
    paths, inside = [], False
    for line in lines[start + 1:]:
        if line.strip() == "paths:":
            inside = True
            continue
        if not inside or line.strip().startswith("#"):
            continue
        match = re.fullmatch(r"\s+- '([^']+)'", line)
        if not match:
            break
        paths.append(match.group(1))
    return paths


def shared_modules(text):
    """SHARED in boundary.test.ts: the app modules the CLI may import."""
    match = re.search(r"^const SHARED = \[([^\]]*)\];", text, re.MULTILINE)
    if match is None:
        raise AssertionError("boundary.test.ts has no `const SHARED = [...]`")
    return re.findall(r'"([^"]+)"', match.group(1))


def shared_path_problems(shared, paths):
    """Each shared module must be a workflow path, and each src/ path a shared module."""
    problems = [f"{module} is in SHARED but not in release.yml's pull_request paths"
                for module in shared if module not in paths]
    problems += [f"{path} is in release.yml's pull_request paths but not in SHARED"
                 for path in paths if path.startswith("src/") and path not in shared]
    if "packages/mgm-cli/**" not in paths:
        problems.append("packages/mgm-cli/** is not in release.yml's pull_request paths")
    return problems


class WorkflowAgreementTest(unittest.TestCase):
    def test_shared_modules_and_workflow_paths_agree(self):
        shared = shared_modules(BOUNDARY_TEST.read_text())
        self.assertTrue(shared)
        self.assertEqual(shared_path_problems(shared, workflow_paths(WORKFLOW.read_text())), [])

    def test_the_agreement_check_fails_both_ways(self):
        shared = ["src/lib/a.ts", "src/lib/b.ts"]
        good = ["scripts/release/**", "packages/mgm-cli/**", "src/lib/a.ts", "src/lib/b.ts"]
        self.assertEqual(shared_path_problems(shared, good), [])
        # A module the CLI starts importing, with no path for it.
        self.assertEqual(shared_path_problems([*shared, "src/lib/c.ts"], good),
                         ["src/lib/c.ts is in SHARED but not in release.yml's pull_request paths"])
        # A path left behind after its module leaves SHARED.
        self.assertEqual(shared_path_problems(["src/lib/a.ts"], good),
                         ["src/lib/b.ts is in release.yml's pull_request paths but not in SHARED"])
        self.assertEqual(shared_path_problems(shared, [p for p in good if p != "packages/mgm-cli/**"]),
                         ["packages/mgm-cli/** is not in release.yml's pull_request paths"])

    def test_reads_the_workflow_paths(self):
        paths = workflow_paths(WORKFLOW.read_text())
        self.assertIn("scripts/release/**", paths)
        self.assertIn(".nvmrc", paths)

    def test_the_three_version_patterns_are_equal(self):
        script = re.search(r"^readonly VERSION_RE='([^']+)'$", SCRIPT.read_text(), re.MULTILINE).group(1)
        workflow = re.search(r"^\s+re='([^']+)'$", WORKFLOW.read_text(), re.MULTILINE).group(1)
        builder = re.search(r'^VERSION_RE = re\.compile\(r"([^"]+)"\)$', BUILDER.read_text(), re.MULTILINE).group(1)
        self.assertEqual(script, workflow)
        self.assertEqual(script, builder)

    def test_the_publish_job_handles_the_archive(self):
        text = WORKFLOW.read_text()
        publish = text[text.index("  publish:"):]
        self.assertIn("mgm-cli-${{ github.event.release.tag_name }}.tgz", publish)
        self.assertIn('"$cli" "$cli.sha256"', publish)
        code = [line for line in text.splitlines() if not line.strip().startswith("#")]
        for word in ("--clobber", "npm publish", "secrets."):
            with self.subTest(word):
                self.assertEqual([line for line in code if word in line], [])


class ScriptTest(unittest.TestCase):
    """build-deploy-asset.sh's handling of the archive."""

    def test_maps_the_builders_exit_codes(self):
        # Checked by reading the script: running the step itself needs the
        # whole build (npm ci, vercel build) before it.
        text = SCRIPT.read_text()
        call = text.index('"$script_dir/cli_archive.py"')
        case = re.search(r"case \$status in\n(.*?)\nesac", text[call:], re.DOTALL).group(1)
        arms = dict(re.findall(r"^\s*(\S+)\)\s*(.*?)\s*;;$", case, re.MULTILINE))
        self.assertEqual(sorted(arms), ["*", "0", "4"])
        self.assertEqual(arms["0"], "")
        self.assertTrue(arms["4"].startswith('die "$EXIT_BUILD"'), arms["4"])
        self.assertTrue(arms["*"].startswith('die "$EXIT_PACKAGE"'), arms["*"])
        self.assertIn("readonly EXIT_BUILD=4", text)
        self.assertIn("readonly EXIT_PACKAGE=5", text)
        self.assertEqual(load_builder().EXIT_CHECK, 4)

    def test_never_replaces_an_existing_cli_archive(self):
        tmp = Path(tempfile.mkdtemp(prefix="mgm-cli-script-test."))
        self.addCleanup(shutil.rmtree, tmp)
        fake_bin = tmp / "bin"
        fake_bin.mkdir()
        uname = fake_bin / "uname"
        uname.write_text('#!/bin/sh\ncase "$1" in -s) echo Darwin ;; -m) echo arm64 ;; *) echo Darwin ;; esac\n')
        uname.chmod(0o755)
        out = tmp / "out"
        out.mkdir()
        for name in ("mgm-cli-v0.0.1-local-darwin-arm64.tgz", "mgm-cli-v0.0.1-local-darwin-arm64.tgz.sha256"):
            with self.subTest(name):
                existing = out / name
                existing.write_text("published")
                env = {"PATH": f"{fake_bin}{os.pathsep}{os.environ['PATH']}", "HOME": str(tmp), "TMPDIR": str(tmp)}
                result = subprocess.run(
                    ["bash", str(SCRIPT), "--version", "v0.0.1", "--out", str(out), "--allow-foreign-platform"],
                    env=env, capture_output=True, text=True, timeout=60,
                )
                self.assertEqual(result.returncode, 3, result.stderr)
                self.assertIn(name, result.stderr)
                self.assertIn("already exists", result.stderr)
                self.assertEqual(existing.read_text(), "published")
                existing.unlink()
        self.assertEqual([p.name for p in tmp.glob("mgm-release.*")], [])


if __name__ == "__main__":
    unittest.main()
