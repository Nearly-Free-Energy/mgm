"""Build, check and pack the mgm command line as an MGM release archive.

    python3 -I cli_archive.py SOURCE ARCHIVE --version VERSION --mtime EPOCH
        [--info FILE]

build-deploy-asset.sh calls this with the commit's export, after its npm ci;
see docs/releasing.md. SOURCE is that tree, ARCHIVE the .tgz to write
(mgm-cli-<version>.tgz) and VERSION the release's (v0.0.1). It also writes
ARCHIVE.sha256 (`<sha256>  <name>`, for sha256sum -c), and replaces neither.

What goes into the archive, an npm package tarball (entries under package/):

  - package.json: the fields of packages/mgm-cli/package.json listed in
    STAGED_FIELDS, with its version replaced by the release's (without the
    leading v) and its bin pointed at the compiled command. Any other field
    (scripts, devDependencies, workspaces…) is left out.
  - dist/: the command and every module it loads, compiled to JavaScript by
    cli_compile.mjs, at the same paths relative to dist/ as the sources'
    relative to SOURCE, so their relative imports resolve unchanged. That
    includes the app modules the CLI imports (under dist/src/lib/).
  - README.md from packages/mgm-cli, and the repository's LICENSE and NOTICE.

It refuses, with exit code 4, a package that:

  - declares a dependency (dependencies, optionalDependencies,
    peerDependencies, bundleDependencies or bundledDependencies). This build
    bundles no dependency: one would make `npm install -g` fetch it from the
    registry. Adding one means bundling it here first, with a lockfile, as
    docs/releasing.md says;
  - loads a module that is neither its own nor a node: built-in (an npm
    package or a bare built-in name), which the archive does not carry, or
    a .node file, or loads one by a name that is not a string literal
    (import(), require(), module.require(), a function from createRequire,
    or their resolve()), which this build cannot follow, or could load one
    where the build cannot see it: createRequire or process handed on as a
    value, node:module beyond its createRequire and isBuiltin, node:process
    whole or its default member, dlopen, getBuiltinModule, eval or Function
    (as a name or a string), a function's constructor reached by name,
    node:vm, node:worker_threads, node:inspector, node:repl or node:sqlite
    (cli_compile.mjs lists the forms);
  - holds a native module: a .node file, a binding.gyp, a package.json with
    gypfile set, or an install script (preinstall, install, postinstall) in
    any package.json in the archive, since any of these builds or loads
    platform code when installed. A .node file or binding.gyp anywhere in
    packages/mgm-cli outside node_modules is refused too, shipped or not;
  - is built from a symlink: a module cli_compile.mjs reaches through one
    or names in a case the file does not have, or a README.md, LICENSE or
    NOTICE that is one, since the file it points at, perhaps outside SOURCE,
    would ship as a regular file; or holds a symlink or anything other than
    regular files and directories;
  - carries a version other than the release's, in the package.json read
    back from the packed archive or as `mgm --version` prints it once
    installed.

Last, it installs the packed archive globally into a new, empty prefix with
npm, with an empty cache, `--offline`, and the registry set to an address
nothing listens on, and runs `mgm --version` from there. So an archive that
needs anything from the registry fails here.

The archive is deterministic for a given tree: entries sorted, uid/gid 0,
empty owner names, the given mtime, modes 0755 for directories and the
command and 0644 for other files; the gzip header has no file name and no
timestamp.

On success prints the archive's SHA-256, the value ARCHIVE.sha256 holds.
With --info, also records the archive's name, SHA-256 and package version in
that build info file (the one vercel_build_output.py wrote) as
"cli": {"archive", "sha256", "version"}; the Release workflow's publish job
checks the archive it publishes against it.
Exit codes: 0 written, 2 usage error, 4 a check failed (each problem is
printed), 5 compiling, packing, installing or writing failed for another
reason. build-deploy-asset.sh turns 4 into its own 4 and any other failure
into its 5; test_cli_archive.py fails while the two disagree.
"""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

# build-deploy-asset.sh reads EXIT_CHECK (the `case $status` after it runs
# this); scripts/tests/test_cli_archive.py fails while the two differ.
EXIT_USAGE = 2
EXIT_CHECK = 4
EXIT_WRITE = 5

# A release version. The same pattern is in build-deploy-asset.sh (VERSION_RE)
# and in .github/workflows/release.yml (`re=` in "Choose the version and
# commit"); scripts/tests/test_cli_archive.py fails while the three differ.
VERSION_RE = re.compile(r"^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z][0-9A-Za-z.-]*)?$")
PACKAGE_DIR = Path("packages") / "mgm-cli"
PACKAGE_NAME = "mgm-cli"
COMMAND = "mgm"
DEPENDENCY_FIELDS = ("dependencies", "optionalDependencies", "peerDependencies", "bundleDependencies",
                     "bundledDependencies")
INSTALL_SCRIPTS = ("preinstall", "install", "postinstall")
COMPILER = Path(__file__).resolve().parent / "cli_compile.mjs"
# Nothing listens on port 9 (discard) here, so a request to the registry fails
# at once instead of reaching the network.
UNREACHABLE_REGISTRY = "http://127.0.0.1:9/"


class Refused(Exception):
    """The package failed a check; args[0] is the list of problems."""


class Failed(Exception):
    """A step failed for a reason other than a check."""


def parse_args(argv):
    parser = argparse.ArgumentParser(prog="cli_archive.py", add_help=True)
    parser.add_argument("source")
    parser.add_argument("archive")
    parser.add_argument("--version", required=True)
    parser.add_argument("--mtime", required=True, type=int)
    parser.add_argument("--info")
    # argparse exits with 2 (EXIT_USAGE) on a usage error and 0 for --help.
    return parser.parse_args(argv)


def read_package(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise Failed(f"reading {path} failed: {exc}") from exc
    if not isinstance(data, dict):
        raise Refused([f"{path} is not a JSON object"])
    return data


def package_problems(data, where, own=True):
    """What refuses a package.json: install scripts, gypfile, and in the CLI's own (own), dependencies."""
    problems = []
    for field in DEPENDENCY_FIELDS if own else ():
        value = data.get(field)
        if value:
            names = ", ".join(sorted(value)) if isinstance(value, (dict, list)) else str(value)
            problems.append(
                f"{where} declares {field} ({names}). The archive carries no dependency and this build "
                "bundles none, so `npm install -g` would fetch it from the registry. Bundle it in "
                "scripts/release/cli_archive.py first (docs/releasing.md), or remove it."
            )
    scripts = data.get("scripts")
    if isinstance(scripts, dict):
        for name in INSTALL_SCRIPTS:
            if name in scripts:
                problems.append(f"{where} has an install script ({name}); the archive holds no native module "
                                "and runs nothing when installed")
    if data.get("gypfile"):
        problems.append(f"{where} sets gypfile; the archive holds no native module")
    return problems


def source_native_files(package_dir):
    """.node files and binding.gyp files in the CLI's source package, outside node_modules."""
    problems = []
    for dirpath, dirnames, filenames in os.walk(package_dir):
        dirnames[:] = sorted(name for name in dirnames if name != "node_modules")
        for name in sorted(filenames):
            if name.endswith(".node") or name == "binding.gyp":
                rel = (Path(dirpath) / name).relative_to(package_dir.parent.parent).as_posix()
                problems.append(f"{rel} is a native module or builds one; the CLI's package holds none, "
                                "so the archive installs on any platform")
    return problems


def compile_sources(source, entry, dist):
    """Runs cli_compile.mjs and returns the files it compiled."""
    try:
        result = subprocess.run(
            ["node", str(COMPILER), str(source), entry, str(dist)],
            capture_output=True, text=True, timeout=300,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise Failed(f"running cli_compile.mjs failed: {exc}") from exc
    if result.returncode != 0:
        raise Failed(f"cli_compile.mjs failed: {result.stderr.strip()}")
    try:
        report = json.loads(result.stdout)
    except ValueError as exc:
        raise Failed(f"cli_compile.mjs printed no report: {exc}") from exc
    problems = list(report["problems"])
    for item in report["packages"]:
        hint = f" (write node:{item['specifier']} for the Node.js built-in)" if item.get("builtin") else ""
        problems.append(
            f"{item['file']} imports {item['specifier']!r}, a package the archive does not carry{hint}. "
            "The archive carries no dependency and this build bundles none (docs/releasing.md)."
        )
    if problems:
        raise Refused(problems)
    return report["files"]


def tree_problems(root):
    """Native modules, install scripts, symlinks and odd files in the staged package."""
    problems = []
    for dirpath, dirnames, filenames in os.walk(root):
        for name in sorted(dirnames + filenames):
            full = Path(dirpath) / name
            rel = full.relative_to(root).as_posix()
            mode = os.lstat(full).st_mode
            if stat.S_ISLNK(mode):
                problems.append(f"{rel} is a symlink; the archive holds only files and directories")
            elif stat.S_ISDIR(mode):
                continue
            elif not stat.S_ISREG(mode):
                problems.append(f"{rel} is not a regular file")
            elif name.endswith(".node"):
                problems.append(f"{rel} is a native module; the archive must install on any platform")
            elif name == "binding.gyp":
                problems.append(f"{rel} builds a native module when installed; the archive must install on any "
                                "platform")
            elif name == "package.json":
                problems.extend(package_problems(read_package(full), rel, own=rel == "package.json"))
    return problems


# The fields of packages/mgm-cli/package.json the archive's package.json
# carries, in this order; any other field stays behind. npm reads name,
# version and bin to install the command, engines to warn on another Node.js,
# and type so Node.js loads the compiled files as ES modules; private keeps the
# archive from being published to a registry by mistake. A field the
# installed command comes to need goes here, with a test in
# test_cli_archive.py.
STAGED_FIELDS = ("name", "version", "private", "description", "license", "type", "bin", "engines")


def staged_package(source_data, version, bin_path):
    """The archive's package.json: STAGED_FIELDS from the source's, with the release's version and bin."""
    data = {field: source_data[field] for field in STAGED_FIELDS if field in source_data}
    data["version"] = version
    data["bin"] = {COMMAND: bin_path}
    return {field: data[field] for field in STAGED_FIELDS if field in data}


def pack(root, archive, mtime, executables):
    """Writes the npm tarball of root (entries under package/) and returns its SHA-256."""
    paths = []
    for dirpath, dirnames, filenames in os.walk(root):
        for name in dirnames + filenames:
            paths.append(os.path.relpath(os.path.join(dirpath, name), root).replace(os.sep, "/"))
    paths.sort()
    with open(archive, "wb") as raw, gzip.GzipFile(
        filename="", mode="wb", fileobj=raw, compresslevel=9, mtime=0
    ) as gz, tarfile.open(fileobj=gz, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for rel in paths:
            full = os.path.join(root, rel)
            st = os.lstat(full)
            info = tarfile.TarInfo("package/" + rel)
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            info.mtime = mtime
            if stat.S_ISDIR(st.st_mode):
                info.type = tarfile.DIRTYPE
                info.mode = 0o755
                tar.addfile(info)
            else:
                info.type = tarfile.REGTYPE
                info.mode = 0o755 if rel in executables else 0o644
                info.size = st.st_size
                with open(full, "rb") as fh:
                    tar.addfile(info, fh)
    return sha256_of(archive)


def packed_package(archive):
    """The package.json in a packed archive, as npm will read it."""
    try:
        with tarfile.open(archive, "r:gz") as tar:
            member = tar.getmember("package/package.json")
            data = json.load(tar.extractfile(member))
    except (OSError, KeyError, ValueError, tarfile.TarError) as exc:
        raise Failed(f"reading package/package.json back from {archive.name} failed: {exc}") from exc
    if not isinstance(data, dict):
        raise Refused(["the archive's package.json is not a JSON object"])
    return data


def sha256_of(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def install_offline(archive, work, version):
    """Installs archive with the registry out of reach and checks `mgm --version`."""
    prefix = work / "prefix"
    home = work / "home"
    cache = work / "cache"
    for directory in (prefix, home, cache):
        directory.mkdir()
    env = {
        "PATH": os.environ.get("PATH", os.defpath),
        "HOME": str(home),
        "npm_config_cache": str(cache),
        "npm_config_userconfig": str(home / ".npmrc"),
        "npm_config_registry": UNREACHABLE_REGISTRY,
        "npm_config_audit": "false",
        "npm_config_fund": "false",
        "npm_config_update_notifier": "false",
    }
    try:
        installed = subprocess.run(
            # An absolute path: npm reads a relative one such as dir/x.tgz as a GitHub repository.
            ["npm", "install", "--global", "--offline", "--prefix", str(prefix), "--loglevel=error",
             str(archive.resolve())],
            env=env, capture_output=True, text=True, timeout=300,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise Failed(f"running npm failed: {exc}") from exc
    if installed.returncode != 0:
        raise Refused([
            "the archive did not install with the registry out of reach (npm install --global --offline, "
            f"empty cache): {(installed.stderr or installed.stdout).strip()}"
        ])
    command = prefix / "bin" / COMMAND
    try:
        ran = subprocess.run([str(command), "--version"], env={"PATH": env["PATH"], "HOME": str(home)},
                             capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.SubprocessError) as exc:
        raise Refused([f"the installed {COMMAND} did not run: {exc}"]) from exc
    if ran.returncode != 0:
        raise Refused([f"the installed `{COMMAND} --version` failed: {ran.stderr.strip()}"])
    printed = ran.stdout.strip()
    if printed != version:
        raise Refused([f"the installed `{COMMAND} --version` printed {printed!r}, not the release's {version!r}"])


def build(source, archive, version, mtime, work):
    """Stages, checks, packs and installs; returns the archive's SHA-256."""
    package_version = version[1:]
    source_data = read_package(source / PACKAGE_DIR / "package.json")
    problems = package_problems(source_data, (PACKAGE_DIR / "package.json").as_posix())
    problems.extend(source_native_files(source / PACKAGE_DIR))
    if source_data.get("name") != PACKAGE_NAME:
        problems.append(f"{PACKAGE_DIR}/package.json names {source_data.get('name')!r}, not {PACKAGE_NAME!r}")
    if source_data.get("type") != "module":
        problems.append(f"{PACKAGE_DIR}/package.json must set \"type\": \"module\"; the compiled files are ES modules")
    bin_field = source_data.get("bin")
    entry = bin_field.get(COMMAND) if isinstance(bin_field, dict) else None
    if not isinstance(entry, str) or not entry.endswith(".ts") or entry.startswith(("/", "..")):
        problems.append(f"{PACKAGE_DIR}/package.json must name the {COMMAND} command's .ts source in bin")
    if problems:
        raise Refused(problems)

    stage = work / "package"
    dist = stage / "dist"
    dist.mkdir(parents=True)
    entry_rel = (PACKAGE_DIR / entry).as_posix()
    compile_sources(source, entry_rel, dist)
    bin_path = "dist/" + entry_rel[: -len(".ts")] + ".js"

    readme = source / PACKAGE_DIR / "README.md"
    licence = source / "LICENSE"
    notice = source / "NOTICE"
    linked = [path.relative_to(source).as_posix() for path in (readme, licence, notice) if path.is_symlink()]
    if linked:
        raise Refused([f"{rel} is a symlink; the archive ships only regular files from the tree" for rel in linked])
    if not licence.is_file():
        raise Refused(["the tree has no LICENSE to ship with the archive"])
    try:
        for path in (readme, licence, notice):
            if path.is_file():
                shutil.copyfile(path, stage / path.name)
        (stage / "package.json").write_text(
            json.dumps(staged_package(source_data, package_version, bin_path), indent=2) + "\n", encoding="utf-8")
    except OSError as exc:
        raise Failed(f"staging the package failed: {exc}") from exc

    problems = tree_problems(stage)
    if problems:
        raise Refused(problems)

    packed = work / archive.name
    try:
        digest = pack(stage, packed, mtime, {bin_path})
    except OSError as exc:
        raise Failed(f"packing failed: {exc}") from exc
    packed_version = packed_package(packed).get("version")
    if packed_version != package_version:
        raise Refused([f"the archive's package.json carries version {packed_version!r}, not the release's "
                       f"{package_version!r}"])
    install_dir = work / "install"
    install_dir.mkdir()
    install_offline(packed, install_dir, package_version)
    try:
        os.replace(packed, archive)
    except OSError:
        try:
            shutil.move(str(packed), str(archive))
        except OSError as exc:
            raise Failed(f"moving the archive to {archive} failed: {exc}") from exc
    return digest


def main(argv):
    args = parse_args(argv)
    source = Path(args.source)
    archive = Path(args.archive)
    if not VERSION_RE.match(args.version):
        print("cli_archive.py: error: --version must look like v0.0.1 or v0.0.1-rc.1", file=sys.stderr)
        return EXIT_USAGE
    if not source.is_dir():
        print(f"cli_archive.py: error: {source} is not a directory", file=sys.stderr)
        return EXIT_USAGE
    if not archive.name.endswith(".tgz"):
        print("cli_archive.py: error: the archive's name must end in .tgz", file=sys.stderr)
        return EXIT_USAGE
    checksum = archive.with_name(archive.name + ".sha256")
    for path in (archive, checksum):
        if path.exists() or path.is_symlink():
            print(f"cli_archive.py: error: {path} already exists; an archive is never replaced", file=sys.stderr)
            return EXIT_USAGE
    info = None
    if args.info is not None:
        try:
            info = json.loads(Path(args.info).read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            print(f"cli_archive.py: error: reading {args.info} failed: {exc}", file=sys.stderr)
            return EXIT_USAGE
        if not isinstance(info, dict):
            print(f"cli_archive.py: error: {args.info} is not a build info object", file=sys.stderr)
            return EXIT_USAGE

    with tempfile.TemporaryDirectory(prefix="mgm-cli-archive.") as tmp:
        try:
            digest = build(source, archive, args.version, args.mtime, Path(tmp))
        except Refused as exc:
            for problem in exc.args[0]:
                print(f"cli_archive.py: check failed: {problem}", file=sys.stderr)
            return EXIT_CHECK
        except Failed as exc:
            print(f"cli_archive.py: error: {exc}", file=sys.stderr)
            return EXIT_WRITE

    try:
        checksum.write_text(f"{digest}  {archive.name}\n", encoding="utf-8")
    except OSError as exc:
        print(f"cli_archive.py: error: writing {checksum} failed: {exc}", file=sys.stderr)
        return EXIT_WRITE
    if info is not None:
        info["cli"] = {"archive": archive.name, "sha256": digest, "version": args.version[1:]}
        info_path = Path(args.info)
        partial = info_path.with_name(info_path.name + ".partial")
        try:
            partial.write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
            os.replace(partial, info_path)
        except OSError as exc:
            print(f"cli_archive.py: error: writing {info_path} failed: {exc}", file=sys.stderr)
            return EXIT_WRITE
    print(digest)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
