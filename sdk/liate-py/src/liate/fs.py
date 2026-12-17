"""
LIATE System Filesystem, `.liate/` Layout, Sandbox Guards & Builtin `fs` Tool (`fs.py`)

Parity with TypeScript `src/core/fs.ts`, `src/layers/environment/sandbox/guard.ts`,
and `src/layers/tools/builtin/fs.ts`.
"""
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
import json
import os
import re
import uuid

LIATE_DIR_NAME = ".liate"

_SENSITIVE_BASENAMES = {
    ".env",
    ".npmrc",
    ".netrc",
    ".git-credentials",
    "id_rsa",
    "id_ed25519",
    "id_dsa",
    "id_ecdsa",
}

_DEFAULT_SKIP_DIRS = {"node_modules", ".git", "dist", "__pycache__", ".venv"}


def resolve_liate_root(cwd: Optional[str] = None) -> str:
    base = cwd or os.getcwd()
    custom_home = (os.environ.get("LIATE_HOME") or "").strip()
    if custom_home:
        return os.path.abspath(custom_home) if os.path.isabs(custom_home) else os.path.abspath(os.path.join(base, custom_home))
    return os.path.abspath(os.path.join(base, LIATE_DIR_NAME))


def resolve_user_liate_root() -> str:
    return os.path.abspath(os.path.join(os.path.expanduser("~"), LIATE_DIR_NAME))


def resolve_liate_subdir(subdir: str, cwd: Optional[str] = None) -> str:
    return os.path.abspath(os.path.join(resolve_liate_root(cwd), subdir))


def resolve_liate_file(relative_path: str, cwd: Optional[str] = None) -> str:
    return resolve_safe_path(relative_path, resolve_liate_root(cwd))


def sanitize_file_slug(name: str, fallback: str = "item") -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "-", (name or "").strip()).strip("-")
    return cleaned or fallback


def _is_escaping_rel(target_abs: str, root_abs: str) -> bool:
    try:
        rel = os.path.relpath(target_abs, root_abs)
    except ValueError:
        return True
    return rel == ".." or rel.startswith(".." + os.sep) or os.path.isabs(rel)


def _resolve_canonical_with_tail(target_abs: str) -> str:
    curr = target_abs
    tail: List[str] = []
    while curr and not os.path.exists(curr):
        parent = os.path.dirname(curr)
        if parent == curr:
            break
        tail.insert(0, os.path.basename(curr))
        curr = parent
    base_real = os.path.realpath(curr) if os.path.exists(curr) else curr
    return os.path.abspath(os.path.join(base_real, *tail)) if tail else base_real


def resolve_safe_path(target_path: str, root_dir: Optional[str] = None, check_symlinks: bool = True) -> str:
    raw = str(target_path or "").strip()
    if not raw:
        raise ValueError("[Liate FS Error]: Path cannot be empty.")

    root_abs = os.path.abspath(root_dir or os.getcwd())
    candidate_abs = os.path.abspath(raw) if os.path.isabs(raw) else os.path.abspath(os.path.join(root_abs, raw))
    if _is_escaping_rel(candidate_abs, root_abs):
        raise PermissionError(f"[Liate FS Security]: Access outside root directory '{root_abs}' denied for '{target_path}'.")

    if check_symlinks:
        real_root = _resolve_canonical_with_tail(root_abs)
        real_candidate = _resolve_canonical_with_tail(candidate_abs)
        if _is_escaping_rel(real_candidate, real_root):
            raise PermissionError(f"[Liate FS Security]: Symlink escape blocked for '{target_path}'.")

    return candidate_abs


def is_sensitive_file_path(target_path: str, allow_sensitive: bool = False) -> bool:
    if allow_sensitive:
        return False
    norm = str(target_path or "").replace("\\", "/").lower()
    base = norm.split("/")[-1]
    if base in _SENSITIVE_BASENAMES or base.startswith(".env."):
        return True
    if re.search(r"\.(pem|key|p12|pfx)$", base):
        return True
    if "/.ssh/" in norm or norm.endswith("/.git/config"):
        return True
    if (
        "/.liate/.env" in norm
        or "/.liate/config.json" in norm
        or "/.liate/config.env" in norm
        or "/.liate/mcp.json" in norm
    ):
        return True
    return False


def _matches_prefix_rule(norm_lower: str, raw_rule: str) -> bool:
    rule = str(raw_rule or "").strip().replace("\\", "/").strip("/").lower()
    if not rule:
        return False
    return (
        norm_lower == rule
        or norm_lower.startswith(f"{rule}/")
        or norm_lower.endswith(f"/{rule}")
        or f"/{rule}/" in norm_lower
    )


def assert_sandbox_path_allowed(
    target_path: str,
    mode: str = "read",
    sandbox: Optional[Dict[str, Any]] = None,
) -> None:
    sbx = sandbox or {}
    if sbx.get("denyFs") or sbx.get("deny_fs"):
        raise PermissionError(f"Layer [E] Sandbox Violation: Filesystem access is disabled (blocked '{target_path}').")
    read_only = sbx.get("readOnlyFs") if "readOnlyFs" in sbx else sbx.get("read_only_fs", True)
    if mode == "write" and read_only:
        raise PermissionError(f"Layer [E] Sandbox Violation: Filesystem writes are disabled in read-only mode (blocked '{target_path}').")

    norm = str(target_path or "").strip().replace("\\", "/").rstrip("/")
    if not norm:
        raise PermissionError("Layer [E] Sandbox Violation: Target path cannot be empty.")

    allow_sens = bool(sbx.get("allowSensitiveFiles") or sbx.get("allow_sensitive_files"))
    if is_sensitive_file_path(norm, allow_sensitive=allow_sens):
        raise PermissionError(f"Layer [E] Sandbox Violation: Sensitive file access denied ('{target_path}').")

    norm_lower = norm.lower()
    for denied in (sbx.get("deniedPaths") or sbx.get("denied_paths") or []):
        if _matches_prefix_rule(norm_lower, denied):
            raise PermissionError(f"Layer [E] Sandbox Violation: Path '{target_path}' matches deniedPaths rule '{denied}'.")

    allowed = sbx.get("allowedPaths") or sbx.get("allowed_paths") or []
    if allowed and not any(_matches_prefix_rule(norm_lower, rule) for rule in allowed):
        raise PermissionError(f"Layer [E] Sandbox Violation: Path '{target_path}' is outside allowedPaths {allowed}.")


def ensure_dir(dir_path: str) -> None:
    os.makedirs(dir_path, exist_ok=True)


def write_file_atomic(file_path: str, content: str) -> None:
    parent = os.path.dirname(file_path)
    if parent:
        ensure_dir(parent)
    tmp_path = f"{file_path}.tmp.{os.getpid()}.{uuid.uuid4().hex[:12]}"
    try:
        with open(tmp_path, "w", encoding="utf-8") as f:
            f.write(content)
        os.replace(tmp_path, file_path)
    except Exception:
        try:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
        except OSError:
            pass
        raise


def read_json_safe(file_path: str, fallback: Any = None) -> Any:
    if not os.path.exists(file_path):
        return fallback
    try:
        with open(file_path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return fallback


def write_json_atomic(file_path: str, data: Any, pretty: bool = True) -> None:
    payload = (json.dumps(data, indent=2) + "\n") if pretty else json.dumps(data)
    write_file_atomic(file_path, payload)


def append_jsonl_line(file_path: str, record: Any) -> None:
    parent = os.path.dirname(file_path)
    if parent:
        ensure_dir(parent)
    with open(file_path, "a", encoding="utf-8") as f:
        f.write(json.dumps(record) + "\n")


def _resolve_runtime_sandbox(context: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    raw_sbx = (context or {}).get("sandbox") or {}
    allow_write_env = (os.environ.get("LIATE_FS_ALLOW_WRITE") or "").strip().lower() == "true"
    deny_fs_env = (os.environ.get("LIATE_FS_DENY") or "").strip().lower() == "true"
    raw_allowed = os.environ.get("LIATE_FS_ALLOWED_PATHS") or ""
    env_allowed = [s.strip() for s in raw_allowed.split(",") if s.strip()] if raw_allowed else None
    return {
        "allowedPaths": raw_sbx.get("allowedPaths") or raw_sbx.get("allowed_paths") or env_allowed,
        "deniedPaths": raw_sbx.get("deniedPaths") or raw_sbx.get("denied_paths"),
        "denyFs": raw_sbx.get("denyFs") if "denyFs" in raw_sbx else raw_sbx.get("deny_fs", deny_fs_env),
        "readOnlyFs": raw_sbx.get("readOnlyFs") if "readOnlyFs" in raw_sbx else raw_sbx.get("read_only_fs", not allow_write_env),
        "allowSensitiveFiles": raw_sbx.get("allowSensitiveFiles") or raw_sbx.get("allow_sensitive_files") or False,
    }


def execute_fs_tool(args: Dict[str, Any], context: Optional[Dict[str, Any]] = None) -> str:
    action = str((args or {}).get("action") or "").strip().lower()
    root_dir = os.getcwd()
    target_input = str((args or {}).get("path") or ".").strip() or "."
    mode = "write" if action in ("write", "mkdir") else "read"
    sandbox = _resolve_runtime_sandbox(context)

    target_abs = resolve_safe_path(target_input, root_dir)
    assert_sandbox_path_allowed(target_abs, mode=mode, sandbox=sandbox)

    if action == "stat":
        if not os.path.exists(target_abs):
            return json.dumps({"exists": False, "path": target_input})
        st = os.stat(target_abs)
        rel = os.path.relpath(target_abs, root_dir).replace("\\", "/")
        return json.dumps({
            "exists": True,
            "path": "." if rel == "." else rel,
            "kind": "dir" if os.path.isdir(target_abs) else "file",
            "sizeBytes": st.st_size,
            "modifiedAt": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat().replace("+00:00", "Z"),
        })

    if action == "list":
        if not os.path.exists(target_abs):
            return json.dumps({"exists": False, "path": target_input, "entries": []})
        limit = min(max(int((args or {}).get("maxEntries") or 80), 1), 250)
        recursive = bool((args or {}).get("recursive"))
        entries: List[Dict[str, Any]] = []

        def _walk(dir_abs: str) -> None:
            if len(entries) >= limit:
                return
            for name in sorted(os.listdir(dir_abs)):
                if len(entries) >= limit:
                    break
                if name in _DEFAULT_SKIP_DIRS:
                    continue
                child = os.path.join(dir_abs, name)
                rel_p = os.path.relpath(child, root_dir).replace("\\", "/")
                is_dir = os.path.isdir(child)
                entries.append({"path": rel_p, "kind": "dir" if is_dir else "file"})
                if is_dir and recursive:
                    _walk(child)

        _walk(target_abs)
        rel_root = os.path.relpath(target_abs, root_dir).replace("\\", "/")
        return json.dumps({"path": "." if rel_root == "." else rel_root, "count": len(entries), "entries": entries})

    if action == "read":
        if not os.path.exists(target_abs):
            raise FileNotFoundError(f"File not found: '{target_input}'")
        if os.path.isdir(target_abs):
            raise IsADirectoryError(f"Path '{target_input}' is a directory; use action 'list'.")
        max_chars = min(max(int((args or {}).get("maxChars") or 32768), 128), 262144)
        with open(target_abs, "r", encoding="utf-8") as f:
            raw_text = f.read()
        lines = raw_text.splitlines()
        start = max(1, int((args or {}).get("startLine") or 1))
        end = min(len(lines), int((args or {}).get("endLine") or len(lines)))
        sliced = "\n".join(lines[start - 1 : end])
        truncated = len(sliced) > max_chars
        if truncated:
            sliced = sliced[:max_chars]
        return json.dumps({
            "path": os.path.relpath(target_abs, root_dir).replace("\\", "/"),
            "totalLines": len(lines),
            "startLine": start,
            "endLine": min(end, len(lines)),
            "truncated": truncated,
            "content": sliced,
        })

    if action == "search":
        query = str((args or {}).get("query") or "").strip()
        if not query:
            raise ValueError("Search requires non-empty 'query' parameter.")
        query_lower = query.lower()
        max_matches = min(max(int((args or {}).get("maxEntries") or 40), 1), 200)
        matches: List[Dict[str, Any]] = []

        def _scan_file(file_abs: str) -> None:
            if len(matches) >= max_matches:
                return
            try:
                assert_sandbox_path_allowed(file_abs, mode="read", sandbox=sandbox)
                if os.path.getsize(file_abs) > 512 * 1024:
                    return
                with open(file_abs, "r", encoding="utf-8", errors="ignore") as f:
                    text = f.read()
                if "\x00" in text:
                    return
                for idx, line in enumerate(text.splitlines()):
                    if query_lower in line.lower():
                        matches.append({
                            "path": os.path.relpath(file_abs, root_dir).replace("\\", "/"),
                            "line": idx + 1,
                            "snippet": line.strip()[:200],
                        })
                        if len(matches) >= max_matches:
                            break
            except Exception:
                return

        if not os.path.exists(target_abs):
            return json.dumps({"query": query, "count": 0, "matches": []})
        if os.path.isfile(target_abs):
            _scan_file(target_abs)
        else:
            for cur_root, dirs, files in os.walk(target_abs):
                dirs[:] = [d for d in sorted(dirs) if d not in _DEFAULT_SKIP_DIRS]
                for fname in sorted(files):
                    if len(matches) >= max_matches:
                        break
                    _scan_file(os.path.join(cur_root, fname))
        return json.dumps({"query": query, "count": len(matches), "matches": matches})

    if action == "mkdir":
        ensure_dir(target_abs)
        return json.dumps({
            "ok": True,
            "action": "mkdir",
            "path": os.path.relpath(target_abs, root_dir).replace("\\", "/"),
        })

    if action == "write":
        content = (args or {}).get("content")
        if not isinstance(content, str):
            raise ValueError("Action 'write' requires string 'content'.")
        write_file_atomic(target_abs, content)
        return json.dumps({
            "ok": True,
            "action": "write",
            "path": os.path.relpath(target_abs, root_dir).replace("\\", "/"),
            "bytesWritten": len(content.encode("utf-8")),
        })

    raise ValueError(f"Unsupported fs action '{action}'. Use: list, read, stat, search, write, mkdir.")


builtin_fs_tool: Dict[str, Any] = {
    "name": "fs",
    "description": "Inspect, read, search, or write workspace files safely under Layer [E] sandbox guards. Actions: list, read, stat, search, write, mkdir.",
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["list", "read", "stat", "search", "write", "mkdir"]},
            "path": {"type": "string"},
            "content": {"type": "string"},
            "query": {"type": "string"},
            "recursive": {"type": "boolean"},
            "startLine": {"type": "number"},
            "endLine": {"type": "number"},
            "maxEntries": {"type": "number"},
            "maxChars": {"type": "number"},
        },
        "required": ["action"],
    },
    "execute": execute_fs_tool,
}
