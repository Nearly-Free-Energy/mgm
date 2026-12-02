"""Tests for scripts/release/build-deploy-asset.sh, vercel_build_output.py,
third_party_notices.py, openapi_document.py, the Vercel CLI lock in
scripts/release/vercel-cli/ and the pins in .github/workflows/release.yml.

The packer, its checks and the notices writer run against small synthetic
Build Output and project directories, and the OpenAPI document's writer
against small documents and the committed one, so these tests need no npm,
network or Vercel CLI. The shell
script is tested only up to the point where it would start building: its
argument handling, the environment it refuses, the host platform it refuses,
the Vercel CLI lock it refuses, a commit without an OpenAPI document, and the
files it never replaces. docs/releasing.md describes a full local run.
"""
import hashlib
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
SCRIPT = RELEASE_DIR / "build-deploy-asset.sh"
CLI_DIR = RELEASE_DIR / "vercel-cli"
WORKFLOW = REPO / ".github" / "workflows" / "release.yml"
PACKER = RELEASE_DIR / "vercel_build_output.py"
NOTICES = RELEASE_DIR / "third_party_notices.py"
OPENAPI = RELEASE_DIR / "openapi_document.py"
# The document `npm run api:openapi` writes; OPENAPI_PATH in the script.
COMMITTED_OPENAPI = REPO / "docs" / "api" / "openapi.json"
COMMIT = "0123456789abcdef0123456789abcdef01234567"
MTIME = 1_760_000_000
# The Test workflow sets this, so that a missing shellcheck fails the gate
# instead of silently skipping the lint check.
REQUIRE_TOOLS = os.environ.get("MGM_TEST_REQUIRE_TOOLS") == "1"


def needs(*tools):
    """Skips a test whose tools are missing, unless the run requires them."""
    missing = [tool for tool in tools if not shutil.which(tool)]
    return unittest.skipIf(bool(missing) and not REQUIRE_TOOLS, f"not installed: {', '.join(missing)}")


def elf_header(machine, bits=64):
    """The first 20 bytes of a little-endian ELF file for the given machine."""
    return b"\x7fELF" + bytes([2 if bits == 64 else 1, 1, 1]) + bytes(9) + (3).to_bytes(2, "little") + machine.to_bytes(2, "little")


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data))


def make_output(root, target="production", architecture="x86_64", runtime="nodejs24.x"):
    """A small Build Output directory shaped like `vercel build --standalone`'s."""
    write_json(root / "config.json", {"version": 3, "routes": []})
    write_json(root / "builds.json", {
        "target": target,
        "cliVersion": "65.1.0",
        "builds": [{"use": "@vercel/next", "requirePath": str(root / "missing" / "dist" / "index.js")}],
    })
    (root / "static").mkdir()
    (root / "static" / "favicon.ico").write_bytes(b"icon")
    func = root / "functions" / "api" / "pay.func"
    write_json(func / ".vc-config.json", {
        "runtime": runtime, "architecture": architecture, "handler": "___next_launcher.cjs",
        "framework": {"slug": "nextjs", "version": "16.4.1"},
    })
    launcher = func / "___next_launcher.cjs"
    launcher.write_text("module.exports = {}\n")
    launcher.chmod(0o755)
    (func / ".env.local.example").write_text("EXAMPLE=1\n")
    native = func / "node_modules" / "argon2" / "prebuilds" / "linux-x64" / "argon2.glibc.node"
    native.parent.mkdir(parents=True)
    native.write_bytes(elf_header(62) + b"\0" * 64)
    # A route alias, as `vercel build` writes them: a relative symlink to a
    # function directory.
    os.symlink("pay.func", root / "functions" / "api" / "pay.rsc.func")
    write_json(root / "functions" / "middleware.func" / ".vc-config.json", {
        "runtime": "edge", "entrypoint": "index.js", "framework": {"slug": "nextjs", "version": "16.4.1"},
    })
    (root / "functions" / "middleware.func" / "index.js").write_text("export default () => {}\n")


class PackerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="mgm-asset-test."))
        self.addCleanup(shutil.rmtree, self.tmp)
        self.output = self.tmp / "output"
        make_output(self.output)

    def pack(self, output=None, name="asset.tar.gz", extra=(), target="production"):
        archive = self.tmp / name
        info = self.tmp / (name + ".json")
        result = subprocess.run(
            [sys.executable, "-I", str(PACKER), str(output or self.output), str(archive),
             "--info", str(info), "--version", "v0.0.1", "--commit", COMMIT, "--mtime", str(MTIME),
             "--target", target, "--node-runtime", "nodejs24.x", "--vercel-cli", "65.1.0", *extra],
            capture_output=True, text=True, timeout=60,
        )
        return result, archive, info

    def assert_refused(self, message, extra=("--require-linux-x64",), target="production"):
        result, archive, _ = self.pack(extra=extra, target=target)
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn(message, result.stderr)
        self.assertFalse(archive.exists())

    def test_packs_and_reports(self):
        result, archive, info = self.pack(extra=["--require-linux-x64"])
        self.assertEqual(result.returncode, 0, result.stderr)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        self.assertEqual(result.stdout.strip(), digest)
        data = json.loads(info.read_text())
        self.assertEqual(data["sha256"], digest)
        self.assertEqual(data["commit"], COMMIT)
        self.assertEqual(data["target"], "production")
        self.assertEqual(data["functions"], {"nodejs": 1, "edge": 1, "other": 0, "aliases": 1})
        self.assertEqual(data["runtimes"], ["edge", "nodejs24.x"])
        self.assertEqual(data["architectures"], ["x86_64"])
        self.assertEqual(data["builders"], [{"use": "@vercel/next", "version": None}])
        self.assertEqual(data["frameworks"], ["nextjs 16.4.1"])
        self.assertEqual(
            data["nativeBinaries"],
            [{"path": "functions/api/pay.func/node_modules/argon2/prebuilds/linux-x64/argon2.glibc.node",
              "format": "ELF 64-bit x86-64"}],
        )

    def test_archive_entries_are_normalised_and_relative(self):
        result, archive, _ = self.pack()
        self.assertEqual(result.returncode, 0, result.stderr)
        raw = archive.read_bytes()
        # gzip header: no FNAME flag, zero MTIME.
        self.assertEqual(raw[3] & 0x08, 0)
        self.assertEqual(raw[4:8], b"\0\0\0\0")
        with tarfile.open(archive) as tar:
            members = tar.getmembers()
        names = [m.name for m in members]
        self.assertEqual(names, sorted(names))
        self.assertIn("config.json", names)
        self.assertTrue(all(not n.startswith(("/", "./", "..")) for n in names))
        for member in members:
            self.assertEqual((member.uid, member.gid, member.uname, member.gname), (0, 0, "", ""))
            self.assertEqual(member.mtime, MTIME)
        by_name = {m.name: m for m in members}
        self.assertTrue(by_name["functions/api/pay.rsc.func"].issym())
        self.assertEqual(by_name["functions/api/pay.rsc.func"].linkname, "pay.func")
        self.assertEqual(by_name["functions/api/pay.func/___next_launcher.cjs"].mode, 0o755)
        self.assertEqual(by_name["config.json"].mode, 0o644)
        self.assertEqual(by_name["static"].mode, 0o755)

    def test_extracts_to_the_same_tree(self):
        result, archive, _ = self.pack()
        self.assertEqual(result.returncode, 0, result.stderr)
        extracted = self.tmp / "extracted"
        extracted.mkdir()
        with tarfile.open(archive) as tar:
            tar.extractall(extracted, filter="data")
        for path in self.output.rglob("*"):
            rel = path.relative_to(self.output)
            twin = extracted / rel
            if path.is_symlink():
                self.assertEqual(os.readlink(twin), os.readlink(path))
            elif path.is_file():
                self.assertEqual(twin.read_bytes(), path.read_bytes(), rel)

    def test_same_output_packs_to_the_same_bytes(self):
        first, archive, _ = self.pack()
        self.assertEqual(first.returncode, 0, first.stderr)
        # A copy with other timestamps, other inodes and a hard link packs the same.
        copy = self.tmp / "copy"
        shutil.copytree(self.output, copy, symlinks=True)
        for path in copy.rglob("*"):
            if not path.is_symlink():
                os.utime(path, (1, 1))
        twin = copy / "static" / "favicon.ico"
        twin.unlink()
        os.link(self.output / "static" / "favicon.ico", twin)
        second, second_archive, _ = self.pack(output=copy, name="again.tar.gz")
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(archive.read_bytes(), second_archive.read_bytes())

    def test_refuses_a_target_other_than_requested(self):
        self.assert_refused("expected 'preview'", target="preview")

    def test_refuses_a_function_that_reads_outside_the_output(self):
        config = self.output / "functions" / "api" / "pay.func" / ".vc-config.json"
        data = json.loads(config.read_text())
        data["filePathMap"] = {"node_modules/x/index.js": "node_modules/x/index.js"}
        config.write_text(json.dumps(data))
        self.assert_refused("--standalone")

    def test_refuses_an_arm64_function(self):
        shutil.rmtree(self.output)
        make_output(self.output, architecture="arm64")
        self.assert_refused("architecture arm64")

    def test_allows_an_arm64_function_without_requiring_linux_x64(self):
        shutil.rmtree(self.output)
        make_output(self.output, architecture="arm64")
        result, _, info = self.pack()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(info.read_text())["architectures"], ["arm64"])

    def test_refuses_a_function_on_another_node_runtime(self):
        shutil.rmtree(self.output)
        make_output(self.output, runtime="nodejs22.x")
        self.assert_refused("runtime nodejs22.x, expected nodejs24.x", extra=())

    def test_refuses_native_modules_for_other_platforms(self):
        native = next(self.output.rglob("*.node"))
        for content, text in [
            (b"\xcf\xfa\xed\xfe" + bytes(28), "Mach-O"),
            (elf_header(183) + bytes(8), "ELF 64-bit aarch64"),
            (b"MZ" + bytes(30), "not an ELF or Mach-O binary"),
        ]:
            with self.subTest(text):
                native.write_bytes(content)
                self.assert_refused(text)

    def test_refuses_symlinks_that_leave_the_output(self):
        link = self.output / "functions" / "api" / "escape.func"
        for target, message in [
            ("../../../outside", "resolves outside the output"),
            ("/etc", "absolute path"),
            ("missing.func", "missing entry"),
        ]:
            with self.subTest(target):
                if link.is_symlink():
                    link.unlink()
                os.symlink(target, link)
                (self.tmp / "outside").mkdir(exist_ok=True)
                self.assert_refused(message, extra=())

    def test_refuses_an_environment_file(self):
        (self.output / "functions" / "api" / "pay.func" / ".env.production").write_text("X=1\n")
        self.assert_refused("an environment file must not be part of the asset", extra=())

    def test_refuses_an_output_without_functions(self):
        shutil.rmtree(self.output / "functions")
        self.assert_refused("no functions", extra=())

    def test_refuses_a_different_cli_version(self):
        builds = self.output / "builds.json"
        data = json.loads(builds.read_text())
        data["cliVersion"] = "64.0.0"
        builds.write_text(json.dumps(data))
        self.assert_refused("Vercel CLI '64.0.0'", extra=())

    def test_records_the_version_of_the_builder_it_loaded(self):
        builds = json.loads((self.output / "builds.json").read_text())
        builder = Path(builds["builds"][0]["requirePath"]).parent.parent
        write_json(builder / "package.json", {"name": "@vercel/next", "version": "26.0.0"})
        result, _, info = self.pack()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(info.read_text())["builders"], [{"use": "@vercel/next", "version": "26.0.0"}])

    # The release notes print the builders and frameworks.
    def test_refuses_a_builder_that_is_not_an_npm_package_name(self):
        builds = self.output / "builds.json"
        data = json.loads(builds.read_text())
        for use in ["@vercel/next](https://example.com)", "Next", "@vercel/next\n- line", None]:
            with self.subTest(use):
                data["builds"][0]["use"] = use
                builds.write_text(json.dumps(data))
                self.assert_refused("which is not an npm package name", extra=())

    def test_refuses_a_builder_version_that_is_not_a_plain_version(self):
        builds = json.loads((self.output / "builds.json").read_text())
        builder = Path(builds["builds"][0]["requirePath"]).parent.parent
        for version in ["26.0.0 `x`", "26.0.0\n- line", "latest"]:
            with self.subTest(version):
                write_json(builder / "package.json", {"name": "@vercel/next", "version": version})
                self.assert_refused("which is not a plain version number", extra=())

    def test_refuses_a_framework_that_is_not_a_plain_name_and_version(self):
        config = self.output / "functions" / "api" / "pay.func" / ".vc-config.json"
        data = json.loads(config.read_text())
        for framework in [
            {"slug": "nextjs", "version": "16.4.1 <b>"},
            {"slug": "nextjs", "version": "16.4.1\n- line"},
            {"slug": "nextjs"},
            {"slug": "Next.js", "version": "16.4.1"},
        ]:
            with self.subTest(framework):
                data["framework"] = framework
                config.write_text(json.dumps(data))
                self.assert_refused("is not a plain name and version number", extra=())


def write_package(directory, name, version, licence=None, files=None):
    """An installed npm package: package.json plus the given top-level files."""
    data = {"name": name, "version": version}
    if licence is not None:
        data["license"] = licence
    write_json(directory / "package.json", data)
    for file_name, text in (files or {}).items():
        path = directory / file_name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)


def make_notices_fixture(tmp):
    """A Build Output directory and the project directory it was built in.

    - argon2 and shared-* are in the function's node_modules, without their
      licence files, as `vercel build --standalone` copies them;
    - bundled is only in a server chunk, named by the chunk's source map, which
      the build left in the project's .next directory;
    - next is in the function, and its prebuilt runtime bundles the
      react-dom copy it vendors under dist/compiled, named by the runtime's
      installed source map;
    - that react-dom's browser build loads the scheduler next vendors beside
      it, which nothing else names; next's own code loads another vendored
      directory, which is not listed for it;
    - the build manifest names a polyfill file in static/_next, whose
      packages come from the supplement, which records its SHA-256;
    - styles is imported by the project's stylesheet;
    - unused is installed but in none of these.

    Returns (output, project, supplement).
    """
    output = tmp / "output"
    project = tmp / "project"
    make_output(output)
    modules = project / "node_modules"
    write_package(modules / "argon2", "argon2", "0.44.0", "MIT", {"LICENSE": "argon2 licence\n"})
    shared = "Shared licence text\n\nCopyright (c) Example\n"
    write_package(modules / "@scope" / "shared-a", "@scope/shared-a", "1.0.0", "MIT", {"LICENSE": shared})
    write_package(modules / "shared-b", "shared-b", "2.0.0", "MIT",
                  {"LICENCE.md": shared.replace("\n", "  \r\n") + "\r\n\r\n"})
    write_package(modules / "bundled", "bundled", "3.0.0", "Apache-2.0",
                  {"LICENSE": "Apache licence text\n", "NOTICE": "bundled notice\n", "license.js": "code"})
    write_package(modules / "nolicence", "nolicence", "1.0.0", "ISC")
    write_package(modules / "next", "next", "16.4.1", "MIT", {"license.md": "next licence\n"})
    compiled = modules / "next" / "dist" / "compiled"
    write_package(compiled / "react-dom", "react-dom-builtin", "0.0.0", None, {
        "LICENSE": "react-dom licence\n",
        "cjs/react-dom-client.production.js":
            'var s=require("next/dist/compiled/scheduler"),n=require("next/dist/lib/not-vendored");\n',
    })
    # Vendored like react-dom, but its package.json has only a name.
    write_json(compiled / "scheduler" / "package.json", {"name": "scheduler-builtin"})
    (compiled / "scheduler" / "LICENSE").write_text("react-dom licence\n")
    (compiled / "scheduler" / "cjs").mkdir()
    (compiled / "scheduler" / "cjs" / "scheduler.production.js").write_text("exports.unstable_now=0\n")
    write_package(compiled / "unloaded", "unloaded-builtin", "0.0.0", None, {"LICENSE": "unloaded licence\n"})
    (modules / "next" / "dist" / "server").mkdir(parents=True)
    (modules / "next" / "dist" / "server" / "next.js").write_text('require("next/dist/compiled/unloaded")\n')
    polyfill = b"!function(){/* polyfills */}();\n"
    (modules / "next" / "dist" / "build" / "polyfills").mkdir(parents=True)
    (modules / "next" / "dist" / "build" / "polyfills" / "polyfill-nomodule.js").write_bytes(polyfill)
    write_package(modules / "styles", "styles", "1.1.0", "MIT", {"LICENSE": "styles licence\n"})
    write_package(modules / "unused", "unused", "9.9.9", "MIT", {"LICENSE": "unused licence\n"})
    (project / "src" / "app").mkdir(parents=True)
    (project / "src" / "app" / "globals.css").write_text('@import "styles";\n@import "./local.css";\n')

    func = output / "functions" / "api" / "pay.func"
    for name in ["argon2", "@scope/shared-a", "shared-b", "nolicence"]:
        shipped = func / "node_modules" / name
        shipped.mkdir(parents=True, exist_ok=True)
        shutil.copy(modules / name / "package.json", shipped / "package.json")
    runtime = func / "node_modules" / "next" / "dist" / "compiled" / "next-server" / "runtime.prod.js"
    runtime.parent.mkdir(parents=True)
    runtime.write_text("module.exports={}\n//# sourceMappingURL=runtime.prod.js.map\n")
    shutil.copy(modules / "next" / "package.json", func / "node_modules" / "next" / "package.json")
    installed_runtime = modules / "next" / "dist" / "compiled" / "next-server"
    installed_runtime.mkdir(parents=True)
    write_json(installed_runtime / "runtime.prod.js.map", {"version": 3, "sources": [
        "webpack://next/./src/server/base-server.ts",
        "webpack://next/./dist/compiled/react-dom/cjs/react-dom.production.js",
    ], "mappings": ""})
    # A package that keeps the comment but not the map.
    (func / "node_modules" / "nolicence" / "index.js").write_text("//# sourceMappingURL=index.js.map\n")

    chunk = func / ".next" / "server" / "chunks" / "ssr" / "page._.js"
    chunk.parent.mkdir(parents=True)
    chunk.write_text("module.exports=[]\n//# sourceMappingURL=page._.js.map\n")
    build_chunks = project / ".next" / "server" / "chunks" / "ssr"
    build_chunks.mkdir(parents=True)
    write_json(build_chunks / "page._.js.map", {"version": 3, "sections": [
        {"offset": {"line": 0, "column": 0}, "map": {"version": 3, "mappings": "", "sources": [
            "../../../../src/app/page.tsx",
            "../../../../node_modules/bundled/dist/index.js",
            "../../../../node_modules/src/not-a-package.ts",
        ]}},
    ]})

    builder = tmp / "cli" / "node_modules" / "@vercel" / "next"
    write_package(builder, "@vercel/next", "26.0.0", "Apache-2.0", {"LICENSE": "builder licence\n"})
    (builder / "dist").mkdir()
    builds = json.loads((output / "builds.json").read_text())
    builds["builds"][0]["requirePath"] = str(builder / "dist" / "index.js")
    write_json(output / "builds.json", builds)

    chunks = output / "static" / "_next" / "static" / "chunks"
    chunks.mkdir(parents=True)
    (chunks / "0polyfill.js").write_bytes(polyfill)
    (chunks / "1main.js").write_text("self.main=1\n")
    media = output / "static" / "_next" / "static" / "media"
    media.mkdir(parents=True)
    (media / "abc123-s.p.woff2").write_bytes(b"wOF2 fake latin\n")
    (media / "def456-s.woff2").write_bytes(b"wOF2 fake latin-ext\n")
    (chunks / "2app.css").write_text(
        '@font-face{font-family:Inter;font-style:normal;font-weight:100 900;font-display:optional;'
        'src:url(../media/abc123-s.p.woff2)format("woff2");unicode-range:U+0000-00FF}'
        '@font-face{font-family:Inter;font-style:normal;font-weight:100 900;font-display:optional;'
        'src:url(/_next/static/media/def456-s.woff2)format("woff2");unicode-range:U+0100-02BA}'
        '@font-face{font-family:Inter Fallback;src:local("Arial");ascent-override:90%}'
        'body{font-family:Inter,Inter Fallback}\n'
    )
    write_json(project / ".next" / "build-manifest.json", {
        "polyfillFiles": ["static/chunks/0polyfill.js"], "rootMainFiles": ["static/chunks/1main.js"],
    })
    supplement = tmp / "supplement"
    write_json(supplement / "supplement.json", {"bundles": [{
        "file": "node_modules/next/dist/build/polyfills/polyfill-nomodule.js",
        "sha256": hashlib.sha256(polyfill).hexdigest(),
        "packages": [
            {"name": "core-js", "version": "3.38.1", "license": "MIT", "texts": ["core-js-3.38.1/LICENSE"]},
            {"name": "whatwg-fetch", "version": "3.0.0", "license": "MIT", "texts": ["whatwg-fetch-3.0.0/LICENSE"]},
        ],
    }], "fonts": [{
        "family": "Inter", "name": "Inter", "license": "OFL-1.1", "texts": ["inter/OFL.txt"],
    }]})
    (supplement / "inter").mkdir()
    (supplement / "inter" / "OFL.txt").write_text("Inter font licence\n")
    (supplement / "core-js-3.38.1").mkdir()
    (supplement / "core-js-3.38.1" / "LICENSE").write_text("core-js licence\n")
    (supplement / "whatwg-fetch-3.0.0").mkdir()
    (supplement / "whatwg-fetch-3.0.0" / "LICENSE").write_text("whatwg-fetch licence\n")
    return output, project, supplement


# How the fixture's Inter is listed: no version, as the shipped supplement records it.
INTER = "Inter (self-hosted font, 2 files in static/_next/static/media)"


class NoticesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="mgm-notices-test."))
        self.addCleanup(shutil.rmtree, self.tmp)
        self.output, self.project, self.supplement = make_notices_fixture(self.tmp)

    def write(self, name="notices.txt", output=None, supplement=True, extra=()):
        """Runs the writer; supplement=False uses the supplement it ships with."""
        notices = self.tmp / name
        extra = [*(["--supplement", str(self.supplement)] if supplement else []), *extra]
        result = subprocess.run(
            [sys.executable, "-I", str(NOTICES), str(output or self.output), str(notices),
             "--project", str(self.project), "--asset", "mgm-vercel-output-v0.0.1.tar.gz",
             "--version", "v0.0.1", "--commit", COMMIT, *extra],
            capture_output=True, text=True, timeout=60,
        )
        return result, notices

    def edit_fonts(self, change):
        """Changes the fixture supplement's fonts list in place."""
        index = self.supplement / "supplement.json"
        data = json.loads(index.read_text())
        change(data["fonts"])
        write_json(index, data)

    def text_number(self, lines, label):
        """The number of the text the package line `label` cites first."""
        block = lines[lines.index(label):]
        return re.search(r"Texts: \[(\d+)\]", "\n".join(block[:4])).group(1)

    def packages(self, text):
        listed = text.split("\nPackages\n--------\n\n", 1)[1].split("\nTexts\n-----\n", 1)[0]
        return {block.split("\n", 1)[0]: block for block in listed.strip().split("\n\n")}

    def test_lists_every_package_in_the_asset(self):
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        text = notices.read_text()
        self.assertEqual(result.stdout.strip(), hashlib.sha256(notices.read_bytes()).hexdigest())
        self.assertTrue(text.startswith("Third-party notices for MGM v0.0.1\n"))
        self.assertIn(COMMIT, text)
        polyfill = "part of next 16.4.1, bundled into dist/build/polyfills/polyfill-nomodule.js"
        self.assertEqual(sorted(self.packages(text)), sorted([
            "@scope/shared-a 1.0.0",
            "@vercel/next 26.0.0 (builder; writes each function's launcher)",
            "argon2 0.44.0",
            "bundled 3.0.0",
            f"core-js 3.38.1 ({polyfill})",
            INTER,
            "next 16.4.1",
            "nolicence 1.0.0",
            "react-dom-builtin 0.0.0 (part of next 16.4.1, at dist/compiled/react-dom)",
            "scheduler-builtin (part of next 16.4.1, at dist/compiled/scheduler)",
            "shared-b 2.0.0",
            "styles 1.1.0",
            f"whatwg-fetch 3.0.0 ({polyfill})",
        ]))
        self.assertNotIn("unused", text)
        self.assertNotIn("unloaded", text)
        self.assertNotIn("not-vendored", text)
        self.assertIn("Packages: 13\n", text)
        # A source-map path that is no installed package is reported, not listed.
        self.assertIn("skipped node_modules/src", result.stderr)

    def test_prints_each_licence_and_notice_in_full(self):
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        text = notices.read_text()
        packages = self.packages(text)
        self.assertIn("Licence: Apache-2.0", packages["bundled 3.0.0"])
        self.assertRegex(packages["bundled 3.0.0"], r"Texts: \[\d+\] LICENSE, \[\d+\] NOTICE")
        for body in ["argon2 licence", "Apache licence text", "bundled notice", "next licence",
                     "react-dom licence", "styles licence", "builder licence", "core-js licence",
                     "whatwg-fetch licence", "Inter font licence"]:
            self.assertEqual(text.count(body), 1, body)
        self.assertNotIn("license.js", text)

    def test_lists_the_vendored_directories_a_listed_one_loads(self):
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        text = notices.read_text()
        block = self.packages(text)["scheduler-builtin (part of next 16.4.1, at dist/compiled/scheduler)"]
        self.assertIn("Licence: not declared in package.json", block)
        # The scheduler ships React's licence, so it cites the text react-dom does.
        cited = re.search(r"Texts: \[(\d+)\] LICENSE", block).group(1)
        react_dom = self.packages(text)["react-dom-builtin 0.0.0 (part of next 16.4.1, at dist/compiled/react-dom)"]
        self.assertIn(f"[{cited}] LICENSE", react_dom)

    def test_lists_the_packages_bundled_into_a_polyfill_file(self):
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        packages = self.packages(notices.read_text())
        polyfill = "part of next 16.4.1, bundled into dist/build/polyfills/polyfill-nomodule.js"
        for name in [f"core-js 3.38.1 ({polyfill})", f"whatwg-fetch 3.0.0 ({polyfill})"]:
            self.assertIn("Licence: MIT", packages[name])
            self.assertRegex(packages[name], r"Texts: \[\d+\] LICENSE")

    def test_lists_a_self_hosted_font_family_from_the_supplement(self):
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        block = self.packages(notices.read_text())[INTER]
        self.assertIn("Licence: OFL-1.1", block)
        self.assertRegex(block, r"Texts: \[\d+\] OFL.txt")

    def test_lists_a_font_family_without_a_version_on_one_line(self):
        # The shipped supplement records Inter with no version, so its line is
        # the name and the origin, with no empty version between them.
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        text = notices.read_text()
        lines = text.splitlines()
        self.assertIn(INTER, lines)
        # The text's heading wraps at 72 columns after the label.
        self.assertIn(f"\n[{self.text_number(lines, INTER)}] {INTER}:\n    OFL.txt\n", text)
        for stray in ("Inter  ", "Inter None", "Inter ()", "Inter (self-hosted font, 2 files in static/_next/static/media) "):
            self.assertNotIn(stray, text)

    def test_lists_a_font_family_with_its_version_when_the_supplement_records_one(self):
        self.edit_fonts(lambda fonts: fonts[0].update(version="4.1"))
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Inter 4.1 (self-hosted font, 2 files in static/_next/static/media)",
                      notices.read_text().splitlines())

    def test_matches_font_families_ignoring_case_and_runs_of_spaces(self):
        # These rules match the supplement's "Inter Display". The match is a
        # little looser than CSS, which keeps spaces inside a quoted name.
        css = self.output / "static" / "_next" / "static" / "chunks" / "2app.css"
        text = css.read_text().replace("font-family:Inter;", "font-family:inter  display;", 1)
        css.write_text(text.replace("font-family:Inter;", "font-family:'INTER DISPLAY';", 1))
        self.edit_fonts(lambda fonts: fonts[0].update(family="Inter Display", name="Inter Display"))
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Inter Display (self-hosted font, 2 files in static/_next/static/media)",
                      notices.read_text().splitlines())

    def test_refuses_a_family_the_supplement_records_twice(self):
        self.edit_fonts(lambda fonts: fonts.append(dict(fonts[0], family="INTER")))
        result, notices = self.write()
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn("font 2 records the family 'INTER' a second time", result.stderr)
        self.assertFalse(notices.exists())

    def test_names_each_directory_that_holds_a_familys_files(self):
        fonts = self.output / "static" / "_next" / "static" / "fonts"
        fonts.mkdir()
        os.replace(self.output / "static" / "_next" / "static" / "media" / "def456-s.woff2", fonts / "def456-s.woff2")
        css = self.output / "static" / "_next" / "static" / "chunks" / "2app.css"
        css.write_text(css.read_text().replace("/_next/static/media/def456", "/_next/static/fonts/def456"))
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Inter (self-hosted font, 2 files in static/_next/static/fonts, static/_next/static/media)",
                      notices.read_text().splitlines())

    def test_counts_a_font_embedded_as_a_data_url(self):
        css = self.output / "static" / "_next" / "static" / "chunks" / "2app.css"
        css.write_text(css.read_text() + '@font-face{font-family:Inter;src:url(data:font/woff2;base64,d09GMg==)}\n')
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Inter (self-hosted font, 2 files in static/_next/static/media, 1 embedded in the CSS as "
                      "data: urls)", notices.read_text().splitlines())

    def test_refuses_an_embedded_font_whose_family_the_supplement_does_not_record(self):
        css = self.output / "static" / "_next" / "static" / "chunks" / "2app.css"
        css.write_text(css.read_text() + '@font-face{font-family:"Icons";src:url("data:font/woff2;base64,d09GMg==")}\n')
        result, notices = self.write()
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn("self-hosts the font family 'Icons' (1 data: url(s))", result.stderr)
        self.assertFalse(notices.exists())

    def test_ignores_a_rule_that_names_only_a_remote_font(self):
        css = self.output / "static" / "_next" / "static" / "chunks" / "2app.css"
        css.write_text(css.read_text() + '@font-face{font-family:Remote;src:url(https://fonts.example/r.woff2)}\n')
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("Remote", notices.read_text())

    def test_ignores_a_rule_that_names_only_a_protocol_relative_font(self):
        css = self.output / "static" / "_next" / "static" / "chunks" / "2app.css"
        css.write_text(css.read_text() + '@font-face{font-family:Remote;src:url(//fonts.example/r.woff2)}\n')
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("Remote", notices.read_text())

    @unittest.skipIf(os.geteuid() == 0, "root reads a directory whatever its mode")
    def test_refuses_a_directory_it_cannot_read(self):
        hidden = self.output / "static" / "_next" / "static" / "hidden"
        hidden.mkdir()
        hidden.chmod(0)
        self.addCleanup(hidden.chmod, 0o755)
        result, notices = self.write()
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn("static/_next/static/hidden: unreadable, so the fonts and stylesheets in it cannot be "
                      "checked", result.stderr)
        self.assertEqual(result.stderr.count("static/_next/static/hidden: unreadable"), 1, result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        self.assertFalse(notices.exists())

    def test_refuses_a_stylesheet_it_cannot_read(self):
        # A dangling link stands for any stylesheet that cannot be read.
        (self.output / "static" / "_next" / "static" / "chunks" / "3gone.css").symlink_to(self.tmp / "missing.css")
        result, notices = self.write()
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn("static/_next/static/chunks/3gone.css: unreadable, so its @font-face rules cannot be "
                      "checked", result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        self.assertFalse(notices.exists())

    def test_refuses_a_font_family_the_supplement_does_not_record(self):
        css = self.output / "static" / "_next" / "static" / "chunks" / "2app.css"
        css.write_text(css.read_text().replace("font-family:Inter;", "font-family:Other Sans;"))
        result, notices = self.write()
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn("self-hosts the font family 'Other Sans' (static/_next/static/media/abc123-s.p.woff2, "
                      "static/_next/static/media/def456-s.woff2)", result.stderr)
        self.assertFalse(notices.exists())

    def test_refuses_a_font_file_no_font_face_rule_names(self):
        (self.output / "static" / "_next" / "static" / "media" / "ghi789-s.woff2").write_bytes(b"wOF2 stray\n")
        result, notices = self.write()
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn("static/_next/static/media/ghi789-s.woff2: a font file that no @font-face rule", result.stderr)
        self.assertFalse(notices.exists())

    def test_refuses_a_polyfill_file_the_supplement_does_not_record(self):
        chunk = self.output / "static" / "_next" / "static" / "chunks" / "0polyfill.js"
        chunk.write_bytes(chunk.read_bytes() + b"/* a newer bundle */\n")
        result, notices = self.write()
        self.assertEqual(result.returncode, 4, result.stderr)
        digest = hashlib.sha256(chunk.read_bytes()).hexdigest()
        self.assertIn(f"static/_next/static/chunks/0polyfill.js: the build manifest names it as a polyfill file, "
                      f"and {self.supplement / 'supplement.json'} records no bundle with its SHA-256 {digest}",
                      result.stderr)
        self.assertFalse(notices.exists())

    def test_refuses_an_output_whose_build_manifest_is_missing(self):
        (self.project / ".next" / "build-manifest.json").unlink()
        result, notices = self.write()
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn(".next/build-manifest.json is unreadable", result.stderr)
        self.assertFalse(notices.exists())

    def test_refuses_a_supplement_text_that_is_missing(self):
        (self.supplement / "whatwg-fetch-3.0.0" / "LICENSE").unlink()
        result, notices = self.write()
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn("whatwg-fetch-3.0.0/LICENSE: unreadable", result.stderr)
        self.assertFalse(notices.exists())

    def test_reads_the_supplement_it_ships_with(self):
        # The fixture's polyfill file is not one the shipped supplement records,
        # so the run stops, but only for that: the supplement itself is read.
        result, notices = self.write(supplement=False)
        self.assertEqual(result.returncode, 4, result.stderr)
        problems = [line for line in result.stderr.splitlines() if "check failed" in line]
        self.assertEqual(len(problems), 1, result.stderr)
        self.assertIn(f"{RELEASE_DIR / 'notices-supplement' / 'supplement.json'} records no bundle", problems[0])
        self.assertFalse(notices.exists())

    def test_the_shipped_supplement_names_files_it_contains(self):
        directory = RELEASE_DIR / "notices-supplement"
        bundles = json.loads((directory / "supplement.json").read_text())["bundles"]
        self.assertTrue(bundles)
        for bundle in bundles:
            self.assertRegex(bundle["sha256"], r"^[0-9a-f]{64}$")
            self.assertTrue(bundle["file"].startswith("node_modules/"), bundle["file"])
            for package in bundle["packages"]:
                self.assertTrue(package["name"] and package["version"] and package["license"], package)
                for text in package["texts"]:
                    self.assertIn("Copyright", (directory / text).read_text(), text)
        fonts = json.loads((directory / "supplement.json").read_text())["fonts"]
        self.assertTrue(fonts)
        for font in fonts:
            self.assertTrue(font["family"] and font["name"] and font["license"], font)
            for text in font["texts"]:
                self.assertIn("Copyright", (directory / text).read_text(), text)

    def test_prints_identical_texts_once(self):
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        text = notices.read_text()
        # CRLF line endings, trailing spaces and blank lines do not make a new text.
        self.assertEqual(text.count("Shared licence text"), 1)
        packages = self.packages(text)
        cited_a = re.search(r"\[(\d+)\] LICENSE", packages["@scope/shared-a 1.0.0"]).group(1)
        cited_b = re.search(r"\[(\d+)\] LICENCE.md", packages["shared-b 2.0.0"]).group(1)
        self.assertEqual(cited_a, cited_b)
        self.assertIn(f"[{cited_a}] @scope/shared-a 1.0.0: LICENSE; shared-b 2.0.0: LICENCE.md", text)

    def test_notes_a_package_without_a_licence_file(self):
        result, notices = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        block = self.packages(notices.read_text())["nolicence 1.0.0"]
        self.assertIn("Licence: ISC", block)
        self.assertIn("no licence or notice text is installed with this package", block)
        self.assertNotIn("Texts:", block)

    def test_is_deterministic_and_sorted(self):
        first, notices = self.write()
        self.assertEqual(first.returncode, 0, first.stderr)
        second, again = self.write(name="again.txt")
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(notices.read_bytes(), again.read_bytes())
        names = list(self.packages(notices.read_text()))
        self.assertEqual(names, sorted(names, key=str.lower))

    def test_refuses_a_bundle_whose_source_map_is_missing(self):
        (self.project / ".next" / "server" / "chunks" / "ssr" / "page._.js.map").unlink()
        result, notices = self.write()
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn("page._.js.map is neither in the output nor in the project directory", result.stderr)
        self.assertFalse(notices.exists())

    def test_refuses_a_package_that_differs_from_the_installed_one(self):
        shipped = self.output / "functions" / "api" / "pay.func" / "node_modules" / "argon2" / "package.json"
        write_json(shipped, {"name": "argon2", "version": "0.43.0", "license": "MIT"})
        result, notices = self.write()
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn("node_modules/argon2: the output's package.json has version '0.43.0'", result.stderr)
        self.assertFalse(notices.exists())

    def test_refuses_an_unknown_builder(self):
        builds = json.loads((self.output / "builds.json").read_text())
        builds["builds"][0]["requirePath"] = str(self.tmp / "missing" / "dist" / "index.js")
        write_json(self.output / "builds.json", builds)
        result, _ = self.write()
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn("builder '@vercel/next'", result.stderr)

    def test_refuses_to_write_into_the_output(self):
        result, notices = self.write(name="output/notices.txt")
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertFalse(notices.exists())

    def test_records_its_name_and_digest_in_the_build_info(self):
        info = self.tmp / "build-info.json"
        write_json(info, {"asset": "mgm-vercel-output-v0.0.1.tar.gz", "sha256": "0" * 64})
        result, notices = self.write(extra=["--info", str(info)])
        self.assertEqual(result.returncode, 0, result.stderr)
        digest = hashlib.sha256(notices.read_bytes()).hexdigest()
        self.assertEqual(result.stdout.strip(), digest)
        self.assertEqual(json.loads(info.read_text()), {
            "asset": "mgm-vercel-output-v0.0.1.tar.gz",
            "sha256": "0" * 64,
            "notices": {"file": "notices.txt", "sha256": digest},
        })

    def test_refuses_build_info_it_cannot_read(self):
        info = self.tmp / "build-info.json"
        for content in [None, "not json", "[]"]:
            with self.subTest(content):
                if content is not None:
                    info.write_text(content)
                result, notices = self.write(extra=["--info", str(info)])
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertFalse(notices.exists())


class OpenApiDocumentTest(unittest.TestCase):
    """The writer that copies the OpenAPI document beside the asset."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="mgm-openapi-test."))
        self.addCleanup(shutil.rmtree, self.tmp)
        self.document = self.tmp / "openapi.json"
        # Formatted as the generator formats it, with a character outside
        # ASCII: the copy must keep every byte, not re-serialise the JSON.
        self.document.write_bytes(
            b'{\n  "openapi": "3.1.0",\n  "info": {\n    "title": "MGM described API",\n'
            b'    "version": "0.2.1",\n    "summary": "Kampala \xe2\x80\x94 routes"\n  },\n  "paths": {}\n}\n'
        )
        self.info = self.tmp / "build-info.json"
        self.before = {
            "asset": "mgm-vercel-output-v0.0.1.tar.gz",
            "sha256": "0" * 64,
            "notices": {"file": "mgm-third-party-notices-v0.0.1.txt", "sha256": "1" * 64},
        }
        write_json(self.info, self.before)

    def write(self, document=None, out_name="mgm-openapi-v0.0.1.json"):
        out = self.tmp / out_name
        result = subprocess.run(
            [sys.executable, "-I", str(OPENAPI), str(document or self.document), str(out), "--info", str(self.info)],
            capture_output=True, text=True, timeout=60,
        )
        return result, out

    def test_copies_the_document_byte_for_byte_and_records_it_in_the_build_info(self):
        result, out = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(out.read_bytes(), self.document.read_bytes())
        digest = hashlib.sha256(self.document.read_bytes()).hexdigest()
        self.assertEqual(result.stdout.strip(), digest)
        self.assertEqual(json.loads(self.info.read_text()), {
            **self.before,
            "openapi": {"file": "mgm-openapi-v0.0.1.json", "sha256": digest},
        })
        self.assertEqual(sorted(p.name for p in self.tmp.glob("*.partial")), [])

    def test_the_committed_document_passes_its_checks(self):
        # The build copies docs/api/openapi.json, so a change to the generator
        # that the writer would refuse fails here, in the Test gate, rather
        # than when a release is built.
        result, out = self.write(document=COMMITTED_OPENAPI)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(out.read_bytes(), COMMITTED_OPENAPI.read_bytes())

    def test_refuses_a_file_that_is_not_an_openapi_3_document(self):
        for content, message in [
            (b"", "not UTF-8 JSON"),
            (b"\xff{}", "not UTF-8 JSON"),
            (b"{not json", "not UTF-8 JSON"),
            (b"[]", "not a JSON object"),
            (b'{"swagger": "2.0", "info": {"title": "t", "version": "1"}}', '"openapi" field'),
            (b'{"openapi": "2.0", "info": {"title": "t", "version": "1"}}', '"openapi" field'),
            (b'{"openapi": "4.0.0", "info": {"title": "t", "version": "1"}}', '"openapi" field'),
            (b'{"openapi": "3.1.0"}', '"info" object'),
            (b'{"openapi": "3.1.0", "info": {"title": "t", "version": 1}}', '"info" object'),
        ]:
            with self.subTest(content):
                self.document.write_bytes(content)
                result, out = self.write()
                self.assertEqual(result.returncode, 4, result.stderr)
                self.assertIn(message, result.stderr)
                self.assertNotIn("Traceback", result.stderr)
                self.assertFalse(out.exists())
                self.assertEqual(json.loads(self.info.read_text()), self.before)

    def test_refuses_a_document_it_cannot_read(self):
        result, out = self.write(document=self.tmp / "missing.json")
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertIn("missing.json: unreadable", result.stderr)
        self.assertFalse(out.exists())

    def test_refuses_build_info_it_cannot_read(self):
        for content in [None, "not json", "[]"]:
            with self.subTest(content):
                if content is None:
                    self.info.unlink(missing_ok=True)
                else:
                    self.info.write_text(content)
                result, out = self.write()
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertFalse(out.exists())


class ScriptTest(unittest.TestCase):
    """The script's refusals, all of which happen before anything is built."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="mgm-asset-script-test."))
        self.addCleanup(shutil.rmtree, self.tmp)
        self.out = self.tmp / "out"
        # Pretends the host is an Apple Silicon Mac.
        self.fake_bin = self.tmp / "bin"
        self.fake_bin.mkdir()
        uname = self.fake_bin / "uname"
        uname.write_text('#!/bin/sh\ncase "$1" in -s) echo Darwin ;; -m) echo arm64 ;; *) echo Darwin ;; esac\n')
        uname.chmod(0o755)

    def run_script(self, *args, extra_env=None, fake_host=False, script=SCRIPT):
        # An explicit environment: the Test workflow's own MGM_TEST_* variables
        # must not reach the script, which refuses MGM_* names.
        env = {"PATH": os.environ["PATH"], "HOME": str(self.tmp), "TMPDIR": str(self.tmp)}
        if fake_host:
            env["PATH"] = f"{self.fake_bin}{os.pathsep}{env['PATH']}"
        env.update(extra_env or {})
        return subprocess.run(
            ["bash", str(script), *args], env=env, capture_output=True, text=True, timeout=60,
        )

    def copy_release_dir(self):
        """A copy of scripts/release in a new git repository with no commits."""
        repo = self.tmp / "repo"
        release = repo / "scripts" / "release"
        shutil.copytree(RELEASE_DIR, release, ignore=shutil.ignore_patterns("__pycache__"))
        subprocess.run(["git", "init", "-q", str(repo)], check=True, capture_output=True)
        return release

    def run_copy(self, release):
        return self.run_script(
            "--version", "v0.0.1", "--out", str(self.out), "--allow-foreign-platform",
            fake_host=True, script=release / "build-deploy-asset.sh",
        )

    def assert_nothing_started(self):
        self.assertFalse(self.out.exists())
        self.assertEqual([p.name for p in self.tmp.glob("mgm-release.*")], [])

    def assert_nothing_built(self):
        """For a refusal after the script has made the output directory."""
        self.assertEqual(list(self.out.iterdir()), [])
        self.assertEqual([p.name for p in self.tmp.glob("mgm-release.*")], [])

    def test_help(self):
        result = self.run_script("--help")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Usage: build-deploy-asset.sh", result.stdout)

    def test_usage_errors(self):
        for args in [
            (),
            ("--out", "x"),
            ("--version", "v0.0.1"),
            ("--version", "0.0.1", "--out", "x"),
            ("--version", "v0.0.1;id", "--out", "x"),
            ("--version", "v0.0.1", "--version", "v0.0.2", "--out", "x"),
            ("--version", "v0.0.1", "--out", "x", "--token=abc"),
        ]:
            with self.subTest(args):
                result = self.run_script(*args)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertNotIn("abc", result.stderr)
        self.assert_nothing_started()

    def test_refuses_installation_settings_and_credentials(self):
        for name in ["NEXT_PUBLIC_SUPABASE_URL", "MGM_BOOTSTRAP_TOKEN", "SUPABASE_SERVICE_ROLE_KEY",
                     "VERCEL_TOKEN", "VERCEL_ORG_ID", "VERCEL_PROJECT_ID"]:
            with self.subTest(name):
                secret = "value-that-must-not-be-printed"
                result = self.run_script("--version", "v0.0.1", "--out", str(self.out), extra_env={name: secret})
                self.assertEqual(result.returncode, 3, result.stderr)
                self.assertIn(name, result.stderr)
                self.assertNotIn(secret, result.stderr + result.stdout)
        self.assert_nothing_started()

    def test_does_not_refuse_unrelated_vercel_variables(self):
        result = self.run_script(
            "--version", "v0.0.1", "--out", str(self.out),
            extra_env={"VERCEL_TELEMETRY_DISABLED": "1"}, fake_host=True,
        )
        # Gets as far as the platform check.
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("--allow-foreign-platform", result.stderr)

    def test_refuses_a_host_other_than_linux_x64(self):
        result = self.run_script("--version", "v0.0.1", "--out", str(self.out), fake_host=True)
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("Darwin arm64", result.stderr)
        self.assertIn("--allow-foreign-platform", result.stderr)
        self.assert_nothing_started()

    def test_never_replaces_an_existing_asset(self):
        self.out.mkdir()
        existing = self.out / "mgm-vercel-output-v0.0.1-local-darwin-arm64.tar.gz"
        existing.write_bytes(b"published")
        result = self.run_script(
            "--version", "v0.0.1", "--out", str(self.out), "--allow-foreign-platform", fake_host=True,
        )
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("already exists", result.stderr)
        self.assertEqual(existing.read_bytes(), b"published")
        self.assertEqual([p.name for p in self.tmp.glob("mgm-release.*")], [])

    def test_never_replaces_existing_notices(self):
        self.out.mkdir()
        existing = self.out / "mgm-third-party-notices-v0.0.1-local-darwin-arm64.txt"
        existing.write_text("published")
        result = self.run_script(
            "--version", "v0.0.1", "--out", str(self.out), "--allow-foreign-platform", fake_host=True,
        )
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn(existing.name, result.stderr)
        self.assertEqual(existing.read_text(), "published")

    def test_never_replaces_an_existing_openapi_document(self):
        self.out.mkdir()
        existing = self.out / "mgm-openapi-v0.0.1-local-darwin-arm64.json.sha256"
        existing.write_text("published")
        result = self.run_script(
            "--version", "v0.0.1", "--out", str(self.out), "--allow-foreign-platform", fake_host=True,
        )
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn(existing.name, result.stderr)
        self.assertEqual(existing.read_text(), "published")
        self.assertEqual([p.name for p in self.tmp.glob("mgm-release.*")], [])

    def test_refuses_a_commit_without_the_openapi_document(self):
        release = self.copy_release_dir()
        repo = release.parents[1]
        # Without the caller's git configuration, which may sign commits.
        git = ["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=test@example.com",
               "-c", "commit.gpgsign=false"]
        env = {"PATH": os.environ["PATH"], "HOME": str(self.tmp), "GIT_CONFIG_NOSYSTEM": "1"}
        subprocess.run([*git, "add", "-A"], check=True, capture_output=True, env=env)
        subprocess.run([*git, "commit", "-q", "-m", "release scripts only"], check=True, capture_output=True, env=env)
        result = self.run_copy(release)
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("the commit has no docs/api/openapi.json", result.stderr)
        self.assert_nothing_built()
        # With the document committed, the script gets past it, to the next
        # thing the commit lacks.
        (repo / "docs" / "api").mkdir(parents=True)
        shutil.copy(COMMITTED_OPENAPI, repo / "docs" / "api" / "openapi.json")
        subprocess.run([*git, "add", "-A"], check=True, capture_output=True, env=env)
        subprocess.run([*git, "commit", "-q", "-m", "the document"], check=True, capture_output=True, env=env)
        result = self.run_copy(release)
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("the commit has no .nvmrc", result.stderr)
        self.assert_nothing_built()

    def test_names_preview_assets(self):
        self.out.mkdir()
        existing = self.out / "mgm-vercel-output-v0.0.1-preview-local-darwin-arm64.build-info.json"
        existing.write_text("{}")
        result = self.run_script(
            "--version", "v0.0.1", "--out", str(self.out), "--preview", "--allow-foreign-platform",
            fake_host=True,
        )
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn(existing.name, result.stderr)

    def test_refuses_an_unknown_commit(self):
        result = self.run_script(
            "--version", "v0.0.1", "--out", str(self.out), "--ref", "no-such-ref-for-this-test",
            "--allow-foreign-platform", fake_host=True,
        )
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("not a commit", result.stderr)

    def test_refuses_a_vercel_cli_that_is_not_pinned_exactly(self):
        release = self.copy_release_dir()
        # The copy as it is gets past the CLI's lock, to the commit (the
        # repository has none).
        result = self.run_copy(release)
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("not a commit", result.stderr)
        manifest = release / "vercel-cli" / "package.json"
        data = json.loads(manifest.read_text())
        for pin in ["^65.1.0", "latest", "65.1", "65.1.0 || 66"]:
            with self.subTest(pin):
                data["dependencies"]["vercel"] = pin
                manifest.write_text(json.dumps(data))
                result = self.run_copy(release)
                self.assertEqual(result.returncode, 3, result.stderr)
                self.assertIn("must pin vercel to an exact version", result.stderr)
        self.assert_nothing_started()

    def test_refuses_a_vercel_cli_without_its_lockfile(self):
        release = self.copy_release_dir()
        (release / "vercel-cli" / "package-lock.json").unlink()
        result = self.run_copy(release)
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("needs package.json and package-lock.json", result.stderr)
        self.assert_nothing_started()

    @needs("shellcheck")
    def test_shellcheck_clean(self):
        self.assertTrue(shutil.which("shellcheck"), "shellcheck is not installed")
        result = subprocess.run(["shellcheck", str(SCRIPT)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


class VercelCliLockTest(unittest.TestCase):
    """The lock the script installs the Vercel CLI from with npm ci."""

    def setUp(self):
        self.manifest = json.loads((CLI_DIR / "package.json").read_text())
        self.lock = json.loads((CLI_DIR / "package-lock.json").read_text())

    def test_pins_one_exact_version_of_the_cli(self):
        pin = self.manifest["dependencies"]["vercel"]
        self.assertEqual(self.manifest["dependencies"], {"vercel": pin})
        self.assertRegex(pin, r"^[0-9]+\.[0-9]+\.[0-9]+$")
        self.assertEqual(self.lock["lockfileVersion"], 3)
        self.assertEqual(self.lock["packages"][""]["dependencies"], {"vercel": pin})
        self.assertEqual(self.lock["packages"]["node_modules/vercel"]["version"], pin)

    def test_locks_every_package_to_the_registry_by_integrity_hash(self):
        packages = {path: entry for path, entry in self.lock["packages"].items() if path}
        self.assertTrue(packages)
        for path, entry in packages.items():
            with self.subTest(path):
                self.assertTrue(path.startswith("node_modules/"))
                self.assertTrue(entry["resolved"].startswith("https://registry.npmjs.org/"), entry["resolved"])
                self.assertRegex(entry["integrity"], r"^sha512-")


class WorkflowTest(unittest.TestCase):
    """The pins in the Release workflow."""

    def setUp(self):
        self.lines = WORKFLOW.read_text().splitlines()

    def test_every_action_is_pinned_to_a_commit_with_its_version(self):
        uses = [line.strip() for line in self.lines if re.match(r"\s*(- )?uses:", line)]
        self.assertTrue(uses)
        for line in uses:
            with self.subTest(line):
                self.assertRegex(line, r"^(- )?uses: [A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+@[0-9a-f]{40} # v[0-9]+\.[0-9]+\.[0-9]+$")

    def test_every_job_runs_on_a_pinned_image(self):
        runs_on = [line.strip() for line in self.lines if re.match(r"\s*runs-on:", line)]
        self.assertEqual(runs_on, ["runs-on: ubuntu-24.04"] * 2)


if __name__ == "__main__":
    unittest.main()
