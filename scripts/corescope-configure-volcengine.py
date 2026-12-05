"""Copy an explicitly selected V2 vendor_a route into CoreScope's private dotenv.

Reads files and the process environment only. Does not import or operate V2,
connect to a database, send model requests, or select a CoreScope capability.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
from urllib.parse import urlsplit


NAMES = ("VOLCENGINE_BASE_URL", "VOLCENGINE_MODEL", "VOLCENGINE_API_KEY")
ASSIGNMENT = re.compile(rb"^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*")


def unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for name, value in pairs:
        if name in result:
            raise ValueError("Duplicate field in provider JSON")
        result[name] = value
    return result


def vendor_a(path: Path) -> dict[str, object]:
    raw = path.read_bytes()
    if len(raw) > 65536:
        raise ValueError("Provider JSON exceeds 64 KiB")
    try:
        document = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique_object)
    except (UnicodeError, json.JSONDecodeError):
        raise ValueError("Provider JSON is not valid UTF-8 JSON") from None
    if not isinstance(document, dict) or type(document.get("version")) is not int or document["version"] != 1:
        raise ValueError("Provider JSON requires version 1")
    providers = document.get("providers")
    profile = providers.get("vendor_a") if isinstance(providers, dict) else None
    if not isinstance(profile, dict):
        raise ValueError("Provider JSON has no vendor_a profile")
    header = profile.get("auth_header", "Authorization")
    if (profile.get("api_mode") != "openai_responses"
            or profile.get("chat_completions_path", "/responses") != "/responses"
            or not isinstance(header, str) or header.lower() != "authorization"
            or profile.get("auth_scheme", "Bearer") != "Bearer"
            or profile.get("cache_identity_field", "prompt_cache_key") != "prompt_cache_key"
            or profile.get("json_mode", True) is not True):
        raise ValueError("vendor_a does not match the configured Bearer/JSON Responses route")
    base = profile.get("base_url")
    model = profile.get("model")
    key_name = profile.get("api_key_env")
    if not all(isinstance(value, str) and value for value in (base, model, key_name)):
        raise ValueError("vendor_a requires base_url, model and api_key_env")
    base = str(base).rstrip("/")
    parts = urlsplit(base)
    if (parts.scheme != "https" or not parts.hostname or parts.username is not None
            or parts.password is not None or parts.query or parts.fragment or "\\" in base
            or re.search(r"[\x00-\x20\x7f]", base)
            or parts.path.endswith("/responses") or (parts.port is not None and not 1 <= parts.port <= 65535)):
        raise ValueError("vendor_a base_url must be HTTPS without credentials/query or the /responses suffix")
    if len(str(model)) > 200 or re.search(r"[\x00-\x20\x7f]", str(model)):
        raise ValueError("vendor_a model is invalid")
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", str(key_name)):
        raise ValueError("vendor_a api_key_env must name an environment variable")
    if profile.get("timeout_seconds", 300) != 300:
        raise ValueError("vendor_a timeout differs from this preset's reviewed 300 seconds")
    return {"base": base, "model": model, "key_name": key_name}


def source_key(v2_root: Path, name: str) -> tuple[str, str]:
    # Match V2 insight_loop/runtime.py's setdefault order without importing runtime.
    if name in os.environ:
        return os.environ[name], "process environment"
    for path in (v2_root / ".env.local", v2_root / "config" / "openrouter.env", v2_root / "config" / "deepseek.env"):
        if not path.is_file():
            continue
        for raw_line in path.read_text(encoding="utf-8-sig").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            if key.strip() == name:
                return value.strip().strip('"').strip("'"), str(path)
    return "", "not found"


def dotenv_literal(value: str) -> bytes:
    if re.search(r"[\x00\r\n]", value):
        raise ValueError("Imported deployment values must be single-line strings")
    quote = "'" if "'" not in value else '"' if '"' not in value else None
    if quote is None:
        raise ValueError("Imported deployment value cannot be represented safely in dotenv")
    return (quote + value + quote).encode("utf-8")


def read_value(line: bytes, start: int) -> tuple[str, bytes]:
    value = line[start:]
    if value.startswith((b"'", b'"')):
        end = value.find(value[:1], 1)
        if end < 0:
            raise ValueError("A destination route setting has an unfinished quoted value")
        suffix = value[end + 1:]
        if suffix.strip() and not suffix.lstrip().startswith(b"#"):
            raise ValueError("A destination route setting has trailing non-comment data")
        return value[1:end].decode("utf-8"), suffix
    before_comment, marker, comment = value.partition(b"#")
    cleaned = before_comment.rstrip(b" \t")
    return cleaned.decode("utf-8"), before_comment[len(cleaned):] + marker + comment


def render_env(original: bytes, values: dict[str, str], replace: bool) -> tuple[bytes, list[str]]:
    bom = b"\xef\xbb\xbf" if original.startswith(b"\xef\xbb\xbf") else b""
    body = original[len(bom):]
    newline = b"\r\n" if b"\r\n" in body else b"\n"
    lines = body.splitlines(keepends=True)
    found: set[str] = set()
    changed: list[str] = []
    rendered: list[bytes] = []
    multiline: bytes | None = None
    for line in lines:
        content = line.rstrip(b"\r\n")
        ending = line[len(content):]
        if multiline:
            rendered.append(line)
            if multiline in content:
                multiline = None
            continue
        match = ASSIGNMENT.match(content)
        name = match[1].decode("ascii") if match else ""
        if name not in values:
            rendered.append(line)
            raw_value = content[match.end():] if match else b""
            if raw_value.startswith((b"'", b'"')) and raw_value.find(raw_value[:1], 1) < 0:
                multiline = raw_value[:1]
            continue
        if name in found:
            raise ValueError("Duplicate destination route setting: " + name)
        found.add(name)
        current, suffix = read_value(content, match.end())
        if current == values[name]:
            rendered.append(line)
            continue
        if current and not replace:
            raise ValueError("Destination route setting differs; review and use --replace: " + name)
        rendered.append(content[:match.end()] + dotenv_literal(values[name]) + suffix + ending)
        changed.append(name)
    if multiline:
        raise ValueError("Destination has an unfinished quoted setting; no file was changed")
    missing = [name for name in NAMES if name not in found]
    result = bom + b"".join(rendered)
    if missing:
        if result and not result.endswith((b"\n", b"\r")):
            result += newline
        result += b"# Private Volcengine Responses route; selected separately per capability." + newline
        result += newline.join(name.encode("ascii") + b"=" + dotenv_literal(values[name]) for name in missing) + newline
        changed.extend(missing)
    return result, changed


def configure(v2_root: Path, providers_file: Path, destination: Path, *, dry_run: bool, replace: bool) -> dict[str, object]:
    v2_root = v2_root.resolve()
    destination = destination.resolve()
    if destination.is_relative_to(v2_root):
        raise ValueError("The destination must be CoreScope's independent .env, outside V2")
    if destination.name != ".env":
        raise ValueError("The destination filename must be .env")
    if not all((destination.parent / relative).is_file() for relative in
               ("package.json", "site/models.ts", "scripts/corescope-runtime.ps1")):
        raise ValueError("The destination must be an existing CoreScope project root")
    profile = vendor_a(providers_file)
    key, origin = source_key(v2_root, str(profile["key_name"]))
    if not key.strip():
        raise ValueError("vendor_a's configured API key is missing; no file was changed")
    values = {"VOLCENGINE_BASE_URL": str(profile["base"]), "VOLCENGINE_MODEL": str(profile["model"]), "VOLCENGINE_API_KEY": key}
    original = destination.read_bytes() if destination.exists() else b""
    result, changed = render_env(original, values, replace)
    if not dry_run and changed:
        destination.parent.mkdir(parents=True, exist_ok=True)
        if destination.exists():
            # Preserve the existing file's ACL/mode and refuse to overwrite a concurrent edit.
            with destination.open("r+b") as handle:
                if handle.read() != original:
                    raise ValueError("Destination changed during preparation; no write was made")
                handle.seek(0)
                handle.write(result)
                handle.truncate()
                handle.flush()
                os.fsync(handle.fileno())
        else:
            descriptor = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, "wb") as handle:
                handle.write(result)
                handle.flush()
                os.fsync(handle.fileno())
    return {"configured": not dry_run, "dryRun": dry_run, "destination": str(destination), "profile": "vendor_a",
            "baseUrl": profile["base"], "model": profile["model"], "timeoutMs": 300000,
            "keyEnvironmentName": profile["key_name"], "keySource": origin, "keyPresent": True,
            "changedKeys": changed, "credentialsPrinted": False,
            "defaultModelChanged": False, "networkRequests": 0, "v2Written": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--v2-root", type=Path, required=True)
    parser.add_argument("--providers-file", type=Path)
    parser.add_argument("--destination", type=Path, default=Path(__file__).resolve().parents[1] / ".env")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--replace", action="store_true", help="Replace an existing different Volcengine route after review")
    args = parser.parse_args()
    profile_file = args.providers_file or args.v2_root / "config" / "deepseek-providers.json"
    try:
        print(json.dumps(configure(args.v2_root, profile_file, args.destination, dry_run=args.dry_run, replace=args.replace), ensure_ascii=False))
    except (OSError, ValueError) as error:
        parser.exit(2, "Configuration refused: " + str(error) + "\n")
