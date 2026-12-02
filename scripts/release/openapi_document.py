"""Copy MGM's OpenAPI document beside a release asset.

    python3 -I openapi_document.py DOCUMENT OUT --info FILE

build-deploy-asset.sh calls this with docs/api/openapi.json of the commit it
built; see docs/releasing.md. The document describes the API the asset
serves: the GUI host's routes and the route of every action MGM's plugins
describe. `npm run api:openapi` generates it from the action registry, and
the script checks, after this, that running that command on the commit
writes the same bytes.

The document is copied byte for byte, so the file a release publishes is the
file the commit holds. It must be a JSON object whose "openapi" field is an
OpenAPI 3.x version and whose "info" object has a title and a version, so
that a file that is not the document is refused rather than published.

On success prints OUT's SHA-256 and records OUT's name and SHA-256 in the
build info file (the one vercel_build_output.py wrote), as
"openapi": {"file": ..., "sha256": ...}; the Release workflow's publish job
checks the document it publishes against it.
Exit codes: 0 written, 2 usage error or unreadable build info, 4 the document
is unreadable or is not an OpenAPI 3.x document (each problem is printed),
5 writing failed.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys

EXIT_USAGE = 2
EXIT_CHECK = 4
EXIT_WRITE = 5

# openapi.ts writes OpenAPI 3.1. A document for another major version of the
# specification may need its readers changed, so it stops the build until
# someone changes this pattern; test_build_deploy_asset.py checks the
# committed document against it.
OPENAPI_VERSION = re.compile(r"3\.[0-9]+\.[0-9]+")


def parse_args(argv):
    parser = argparse.ArgumentParser(prog="openapi_document.py", add_help=True)
    parser.add_argument("document")
    parser.add_argument("out")
    parser.add_argument("--info", required=True)
    # argparse exits with 2 (EXIT_USAGE) on a usage error and 0 for --help.
    return parser.parse_args(argv)


def problems_with(content):
    """Why `content` cannot be published as the OpenAPI document, if it cannot."""
    try:
        document = json.loads(content.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        return [f"not UTF-8 JSON ({exc})"]
    if not isinstance(document, dict):
        return ["not a JSON object"]
    problems = []
    version = document.get("openapi")
    if not (isinstance(version, str) and OPENAPI_VERSION.fullmatch(version)):
        problems.append('its "openapi" field is not an OpenAPI 3.x version')
    info = document.get("info")
    if not (isinstance(info, dict) and isinstance(info.get("title"), str) and isinstance(info.get("version"), str)):
        problems.append('its "info" object has no title and version')
    return problems


def write_replacing(path, data):
    """Writes `data` to `path` through a partial file, so a failed write leaves no half file."""
    partial = path.with_name(path.name + ".partial")
    partial.write_bytes(data)
    os.replace(partial, path)


def main(argv):
    args = parse_args(argv)
    document = Path(args.document)
    out = Path(args.out)
    info_path = Path(args.info)
    try:
        info = json.loads(info_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        print(f"openapi_document.py: error: reading {info_path} failed: {exc}", file=sys.stderr)
        return EXIT_USAGE
    if not isinstance(info, dict):
        print(f"openapi_document.py: error: {info_path} is not a build info object", file=sys.stderr)
        return EXIT_USAGE

    try:
        content = document.read_bytes()
    except OSError as exc:
        print(f"openapi_document.py: check failed: {document}: unreadable ({exc})", file=sys.stderr)
        return EXIT_CHECK
    problems = problems_with(content)
    if problems:
        for problem in problems:
            print(f"openapi_document.py: check failed: {document}: {problem}", file=sys.stderr)
        return EXIT_CHECK

    digest = hashlib.sha256(content).hexdigest()
    try:
        write_replacing(out, content)
    except OSError as exc:
        print(f"openapi_document.py: error: writing {out} failed: {exc}", file=sys.stderr)
        return EXIT_WRITE
    info["openapi"] = {"file": out.name, "sha256": digest}
    try:
        write_replacing(info_path, (json.dumps(info, indent=2) + "\n").encode("utf-8"))
    except OSError as exc:
        print(f"openapi_document.py: error: writing {info_path} failed: {exc}", file=sys.stderr)
        return EXIT_WRITE
    print(digest)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
