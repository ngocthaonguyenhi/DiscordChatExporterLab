#!/usr/bin/env python3
"""Validate the extension and package it into dist/<name>-<version>.zip.

Usage:
    python3 scripts/package.py          # validate + build the zip
    python3 scripts/package.py --check  # validate only

Validation catches the usual "missing from the package" bugs:
  * every file referenced by manifest.json exists AND is inside the package
  * every <script src>/<link href> in packaged HTML pages resolves
  * every relative ES-module import in packaged JS files resolves
  * icons are real PNGs whose pixel size matches the manifest key
  * required Chrome Web Store fields (MV3, name, version, 128px icon)

Only the standard library is used, so it runs anywhere Python 3.8+ exists.
"""
import json
import pathlib
import posixpath
import re
import struct
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
PACKAGE_NAME = "discord-message-exporter"

# Files/directories (relative to ROOT) that make up the shipped extension.
INCLUDE = ["manifest.json", "LICENSE", "icons", "popup", "export", "src"]
EXCLUDE_NAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}
EXCLUDE_SUFFIXES = {".map", ".pem", ".zip", ".crx"}

HTML_REF_RE = re.compile(r"""<(?:script|link|img)\b[^>]*?\b(?:src|href)\s*=\s*["']([^"']+)["']""", re.I)
JS_IMPORT_RE = re.compile(
    r"""(?:\bimport\s*(?:[\w*{}\s,]+\s*from\s*)?|\bexport\s*[\w*{}\s,]+\s*from\s*|\bimport\s*\(\s*)["'](\.{1,2}/[^"']+)["']"""
)
VERSION_RE = re.compile(r"^\d{1,5}(\.\d{1,5}){0,3}$")


class Problems(list):
    def add(self, msg):
        self.append(msg)


def collect_files():
    files = []
    for entry in INCLUDE:
        path = ROOT / entry
        if not path.exists():
            continue
        candidates = [path] if path.is_file() else sorted(p for p in path.rglob("*") if p.is_file())
        for p in candidates:
            if p.name in EXCLUDE_NAMES or p.suffix in EXCLUDE_SUFFIXES:
                continue
            if any(part.startswith(".") for part in p.relative_to(ROOT).parts):
                continue
            files.append(p.relative_to(ROOT).as_posix())
    return sorted(set(files))


def manifest_refs(m):
    refs = []
    for key, value in (m.get("icons") or {}).items():
        refs.append(("icons." + key, value))
    action = m.get("action") or {}
    if action.get("default_popup"):
        refs.append(("action.default_popup", action["default_popup"]))
    icon = action.get("default_icon")
    if isinstance(icon, str):
        refs.append(("action.default_icon", icon))
    elif isinstance(icon, dict):
        refs += [("action.default_icon." + k, v) for k, v in icon.items()]
    background = m.get("background") or {}
    if background.get("service_worker"):
        refs.append(("background.service_worker", background["service_worker"]))
    for i, cs in enumerate(m.get("content_scripts") or []):
        refs += [(f"content_scripts[{i}].js", p) for p in cs.get("js", [])]
        refs += [(f"content_scripts[{i}].css", p) for p in cs.get("css", [])]
    for i, war in enumerate(m.get("web_accessible_resources") or []):
        refs += [(f"web_accessible_resources[{i}]", p) for p in war.get("resources", []) if "*" not in p]
    if m.get("options_page"):
        refs.append(("options_page", m["options_page"]))
    return refs


def normalize(path):
    return posixpath.normpath(path.lstrip("/"))


def png_size(data):
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        return None
    return struct.unpack(">II", data[16:24])


def is_external(ref):
    return re.match(r"^(?:[a-z][a-z0-9+.-]*:|//|#)", ref, re.I) is not None


def validate(files):
    problems = Problems()
    packaged = set(files)

    manifest_path = ROOT / "manifest.json"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        problems.add("manifest.json is missing")
        return problems, None
    except json.JSONDecodeError as err:
        problems.add(f"manifest.json is not valid JSON: {err}")
        return problems, None

    if manifest.get("manifest_version") != 3:
        problems.add("manifest_version must be 3")
    if not manifest.get("name"):
        problems.add("manifest is missing 'name'")
    if not VERSION_RE.match(str(manifest.get("version", ""))):
        problems.add(f"invalid version {manifest.get('version')!r} (expected e.g. 1.2.3)")
    if "128" not in (manifest.get("icons") or {}):
        problems.add("manifest 'icons' must include a 128px icon (required by the Chrome Web Store)")
    if str(manifest.get("name", "")).startswith("__MSG_") and "_locales" not in INCLUDE:
        problems.add("manifest uses __MSG_ placeholders but _locales is not packaged")

    # 1. Manifest references.
    for field, ref in manifest_refs(manifest):
        rel = normalize(ref)
        if not (ROOT / rel).is_file():
            problems.add(f"manifest {field}: file not found: {ref}")
        elif rel not in packaged:
            problems.add(f"manifest {field}: {ref} exists but is NOT included in the package (update INCLUDE)")
        if field.startswith(("icons.", "action.default_icon.")) and (ROOT / rel).is_file():
            size = png_size((ROOT / rel).read_bytes())
            expected = field.rsplit(".", 1)[-1]
            if size is None:
                problems.add(f"manifest {field}: {ref} is not a valid PNG")
            elif expected.isdigit() and size != (int(expected), int(expected)):
                problems.add(f"manifest {field}: {ref} is {size[0]}x{size[1]}, expected {expected}x{expected}")

    # 2. HTML references and 3. JS module imports.
    for rel in files:
        if rel.endswith(".html"):
            text = (ROOT / rel).read_text(encoding="utf-8")
            for ref in HTML_REF_RE.findall(text):
                if is_external(ref):
                    continue
                ref_path = ref.split("?")[0].split("#")[0]
                target = normalize(ref_path) if ref_path.startswith("/") else normalize(posixpath.join(posixpath.dirname(rel), ref_path))
                if target not in packaged:
                    problems.add(f"{rel}: references missing file {ref}")
        elif rel.endswith((".js", ".mjs")):
            text = (ROOT / rel).read_text(encoding="utf-8")
            for ref in JS_IMPORT_RE.findall(text):
                target = normalize(posixpath.join(posixpath.dirname(rel), ref))
                if target not in packaged:
                    problems.add(f"{rel}: imports missing module {ref}")

    return problems, manifest


def build_zip(files, version):
    DIST.mkdir(exist_ok=True)
    out = DIST / f"{PACKAGE_NAME}-{version}.zip"
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for rel in files:
            info = zipfile.ZipInfo(rel, date_time=(1980, 1, 1, 0, 0, 0))  # reproducible builds
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, (ROOT / rel).read_bytes())
    return out


def main(argv):
    check_only = "--check" in argv
    files = collect_files()
    problems, manifest = validate(files)

    if problems:
        print(f"Found {len(problems)} problem(s):", file=sys.stderr)
        for p in problems:
            print(f"  - {p}", file=sys.stderr)
        return 1

    print(f"OK: {len(files)} files validated.")
    if check_only:
        return 0

    out = build_zip(files, manifest["version"])
    print(f"Built {out.relative_to(ROOT)} ({out.stat().st_size / 1024:.1f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
