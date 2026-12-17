"""
Layer [E] Environment Structured Agent Logger (`logs.py`)

Append-only JSONL execution, orchestration, tool, and HITL audit logging
matching TypeScript `src/layers/environment/logs.ts` with automatic secret redaction
and `.liate/logs` disk persistence.
"""
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Optional, Set, Union
import json
import os
import re
import uuid

from .checkpoint import is_test_environment
from .fs import append_jsonl_line, resolve_liate_subdir, sanitize_file_slug

LEVEL_RANK: Dict[str, int] = {
    "debug": 10,
    "info": 20,
    "warn": 30,
    "error": 40,
}

_SENSITIVE_KEY_RE = re.compile(
    r"^(?:.*[-_])?(?:api[-_]?key|token|secret|password|passwd|authorization|auth|credential|subscription[-_]?key|private[-_]?key)$",
    re.IGNORECASE,
)

_SENSITIVE_STRING_PATTERNS = [
    re.compile(r"\bBearer\s+[A-Za-z0-9._\-]{6,}", re.IGNORECASE),
    re.compile(r"\bsk[_-][A-Za-z0-9._\-]{6,}"),
    re.compile(r"\bpk[_-][A-Za-z0-9._\-]{6,}"),
]


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def mask_secret_value(value: str) -> str:
    if not value or len(value) <= 8:
        return "******"
    return f"{value[:4]}...{value[-4:]}"


def resolve_default_logs_dir() -> Optional[str]:
    env_dir = (os.environ.get("LIATE_LOG_DIR") or "").strip()
    if env_dir:
        return None if env_dir == ":memory:" else os.path.abspath(os.path.join(os.getcwd(), env_dir))
    return None if is_test_environment() else resolve_liate_subdir("logs")


def _scrub_string(text: str, secrets: List[str]) -> str:
    out = text
    for secret in secrets:
        if secret and len(secret) >= 6 and secret in out:
            out = out.replace(secret, mask_secret_value(secret))

    def _replace_match(m: re.Match[str]) -> str:
        tok = m.group(0)
        if tok.lower().startswith("bearer "):
            return f"Bearer {mask_secret_value(tok[7:].strip())}"
        return mask_secret_value(tok)

    for pattern in _SENSITIVE_STRING_PATTERNS:
        out = pattern.sub(_replace_match, out)
    return out


def redact_log_data(
    value: Any,
    secret_values: Iterable[str] = (),
    _seen: Optional[Set[int]] = None,
) -> Any:
    secrets = [s for s in secret_values if isinstance(s, str) and len(s) >= 6]
    if _seen is None:
        _seen = set()

    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return _scrub_string(value, secrets)
    if isinstance(value, BaseException):
        return {
            "name": type(value).__name__,
            "message": _scrub_string(str(value), secrets),
        }

    obj_id = id(value)
    if isinstance(value, (dict, list, tuple, set)):
        if obj_id in _seen:
            return "[Circular]"
        _seen.add(obj_id)

    if isinstance(value, list):
        return [redact_log_data(item, secrets, _seen) for item in value]
    if isinstance(value, tuple):
        return [redact_log_data(item, secrets, _seen) for item in value]
    if isinstance(value, dict):
        out: Dict[str, Any] = {}
        for k, v in value.items():
            key_str = str(k)
            if _SENSITIVE_KEY_RE.match(key_str) and v is not None:
                out[key_str] = mask_secret_value(v) if isinstance(v, str) else "******"
            else:
                out[key_str] = redact_log_data(v, secrets, _seen)
        return out
    return str(value)


def _parse_iso_ms(ts: str) -> Optional[float]:
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        return dt.timestamp() * 1000.0
    except Exception:
        return None


class AgentLogger:
    def __init__(
        self,
        target: Optional[Union[bool, str, Dict[str, Any]]] = None,
        secret_values: Iterable[str] = (),
    ):
        self._secret_values: Set[str] = {
            s for s in secret_values if isinstance(s, str) and len(s) >= 6
        }
        self._dir_path: Optional[str] = None
        self._file_path: Optional[str] = None
        self._memory_entries: List[Dict[str, Any]] = []

        env_level = (os.environ.get("LIATE_LOG_LEVEL") or "").strip().lower()
        default_level = env_level if env_level in LEVEL_RANK else "info"
        echo_console = os.environ.get("LIATE_LOG_CONSOLE") == "true"

        if target is False:
            self._disabled = True
            self._min_level = default_level
            self._echo_console = False
            return

        self._disabled = False
        raw_target: Optional[Union[bool, str]] = None
        cfg_level: Optional[str] = None

        if isinstance(target, dict):
            raw_target = target.get("target") if "target" in target else target.get("dir")
            cfg_level = target.get("level")
            if "console" in target and target["console"] is not None:
                echo_console = bool(target["console"])
            if target.get("target") is False:
                self._disabled = True
        else:
            raw_target = target

        self._min_level = (
            cfg_level.lower()
            if isinstance(cfg_level, str) and cfg_level.lower() in LEVEL_RANK
            else default_level
        )
        self._echo_console = echo_console

        if raw_target is None:
            default_dir = resolve_default_logs_dir()
            if default_dir:
                self._dir_path = default_dir
            return

        if raw_target is True:
            self._dir_path = resolve_liate_subdir("logs")
            return

        if isinstance(raw_target, str):
            cleaned = raw_target.strip()
            if not cleaned or cleaned == ":memory:":
                return
            abs_path = cleaned if os.path.isabs(cleaned) else os.path.abspath(os.path.join(os.getcwd(), cleaned))
            _, ext = os.path.splitext(abs_path)
            if ext.lower() in (".jsonl", ".log"):
                self._file_path = abs_path
            else:
                self._dir_path = abs_path

    def register_secrets(self, values: Iterable[Optional[str]]) -> None:
        for val in values:
            if isinstance(val, str) and len(val) >= 6:
                self._secret_values.add(val)

    def get_directory(self) -> Optional[str]:
        return self._dir_path

    def get_log_file_path(self, agent_name: Optional[str] = None) -> Optional[str]:
        if self._file_path:
            return self._file_path
        if not self._dir_path:
            return None
        return os.path.join(self._dir_path, f"{sanitize_file_slug(agent_name or 'agent', 'agent')}.jsonl")

    def _should_log(self, level: str) -> bool:
        if self._disabled:
            return False
        return LEVEL_RANK.get(level, 20) >= LEVEL_RANK.get(self._min_level, 20)

    def write(
        self,
        agent_name: str,
        event: str,
        *,
        level: str = "info",
        run_id: Optional[str] = None,
        trace_id: Optional[str] = None,
        session_id: Optional[str] = None,
        duration_ms: Optional[float] = None,
        message: Optional[str] = None,
        data: Optional[Dict[str, Any]] = None,
    ) -> Optional[Dict[str, Any]]:
        norm_level = level.lower() if isinstance(level, str) else "info"
        if not self._should_log(norm_level):
            return None

        secrets = list(self._secret_values)
        entry: Dict[str, Any] = {
            "id": f"log_{uuid.uuid4()}",
            "timestamp": _utc_now(),
            "level": norm_level,
            "agentName": agent_name,
            "event": event,
        }
        if run_id:
            entry["runId"] = run_id
        if trace_id:
            entry["traceId"] = trace_id
        if session_id:
            entry["sessionId"] = session_id
        if duration_ms is not None:
            entry["durationMs"] = round(float(duration_ms), 2)
        if message is not None:
            entry["message"] = _scrub_string(str(message), secrets)
        if data is not None:
            entry["data"] = redact_log_data(data, secrets)

        self._memory_entries.append(entry)
        if len(self._memory_entries) > 5000:
            self._memory_entries = self._memory_entries[-5000:]

        out_path = self.get_log_file_path(agent_name)
        if out_path:
            append_jsonl_line(out_path, entry)

        if self._echo_console:
            suffix = f": {entry['message']}" if entry.get("message") else ""
            dur = f" ({entry['durationMs']}ms)" if "durationMs" in entry else ""
            print(f"[Liate:{norm_level.upper()}] [{agent_name}] {event}{dur}{suffix}")

        return entry

    def debug(self, agent_name: str, event: str, data: Optional[Dict[str, Any]] = None, **meta: Any) -> Optional[Dict[str, Any]]:
        return self.write(agent_name, event, level="debug", data=data, **meta)

    def info(self, agent_name: str, event: str, data: Optional[Dict[str, Any]] = None, **meta: Any) -> Optional[Dict[str, Any]]:
        return self.write(agent_name, event, level="info", data=data, **meta)

    def warn(self, agent_name: str, event: str, data: Optional[Dict[str, Any]] = None, **meta: Any) -> Optional[Dict[str, Any]]:
        return self.write(agent_name, event, level="warn", data=data, **meta)

    def error(self, agent_name: str, event: str, data: Optional[Dict[str, Any]] = None, **meta: Any) -> Optional[Dict[str, Any]]:
        return self.write(agent_name, event, level="error", data=data, **meta)

    def _read_disk_entries(self, agent_name: Optional[str] = None) -> List[Dict[str, Any]]:
        files: List[str] = []
        if self._file_path:
            if os.path.exists(self._file_path):
                files.append(self._file_path)
        elif self._dir_path and os.path.exists(self._dir_path):
            if agent_name:
                direct = os.path.join(self._dir_path, f"{sanitize_file_slug(agent_name, 'agent')}.jsonl")
                if os.path.exists(direct):
                    files.append(direct)
            else:
                for fname in os.listdir(self._dir_path):
                    if fname.endswith(".jsonl") or fname.endswith(".log"):
                        files.append(os.path.join(self._dir_path, fname))

        parsed: List[Dict[str, Any]] = []
        for fpath in files:
            with open(fpath, "r", encoding="utf-8") as f:
                for line in f:
                    stripped = line.strip()
                    if stripped:
                        parsed.append(json.loads(stripped))
        parsed.sort(key=lambda e: str(e.get("timestamp") or ""))
        return parsed

    def query(
        self,
        *,
        agent_name: Optional[str] = None,
        run_id: Optional[str] = None,
        trace_id: Optional[str] = None,
        session_id: Optional[str] = None,
        level: Optional[str] = None,
        min_level: Optional[str] = None,
        event: Optional[str] = None,
        since: Optional[Union[str, float]] = None,
        limit: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        source = (
            self._read_disk_entries(agent_name)
            if (self._file_path or self._dir_path)
            else list(self._memory_entries)
        )
        min_rank = LEVEL_RANK.get(min_level.lower()) if isinstance(min_level, str) else None
        since_ms: Optional[float] = None
        if since is not None:
            since_ms = float(since) if isinstance(since, (int, float)) else _parse_iso_ms(str(since))

        filtered: List[Dict[str, Any]] = []
        for entry in source:
            if agent_name and entry.get("agentName") != agent_name:
                continue
            if run_id and entry.get("runId") != run_id:
                continue
            if trace_id and entry.get("traceId") != trace_id:
                continue
            if session_id and entry.get("sessionId") != session_id:
                continue
            if event and entry.get("event") != event:
                continue
            if level and entry.get("level") != level.lower():
                continue
            if min_rank is not None and LEVEL_RANK.get(str(entry.get("level", "")), 0) < min_rank:
                continue
            if since_ms is not None:
                ts_ms = _parse_iso_ms(str(entry.get("timestamp") or ""))
                if ts_ms is not None and ts_ms < since_ms:
                    continue
            filtered.append(entry)

        if limit is not None and limit > 0 and len(filtered) > limit:
            filtered = filtered[-limit:]
        return filtered

    def clear(self, agent_name: Optional[str] = None) -> None:
        if agent_name:
            self._memory_entries = [e for e in self._memory_entries if e.get("agentName") != agent_name]
            target_file = self.get_log_file_path(agent_name)
            if target_file and not self._file_path and os.path.exists(target_file):
                os.remove(target_file)
            return

        self._memory_entries = []
        if self._file_path and os.path.exists(self._file_path):
            os.remove(self._file_path)
        elif self._dir_path and os.path.exists(self._dir_path):
            for fname in os.listdir(self._dir_path):
                if fname.endswith(".jsonl") or fname.endswith(".log"):
                    os.remove(os.path.join(self._dir_path, fname))


default_agent_logger = AgentLogger(resolve_default_logs_dir())


def list_logged_agents(logger: AgentLogger = default_agent_logger) -> List[str]:
    directory = logger.get_directory()
    if not directory or not os.path.exists(directory):
        return sorted({str(e.get("agentName")) for e in logger.query() if e.get("agentName")})
    return sorted(
        os.path.splitext(fname)[0]
        for fname in os.listdir(directory)
        if fname.endswith(".jsonl")
    )
