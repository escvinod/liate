"""
Runtime Version, SemVer 2.0.0 Engine, Runtime Introspection, and Protocol Metadata
for the LIATE Python SDK.
"""
import platform
import re
import sys
from typing import Any, Dict, List, Optional

__version__ = "0.6.0"
VERSION = __version__
PACKAGE_NAME = "liate"
LIATE_SPEC_VERSION = "1.0"
PROTOCOL_VERSIONS = {
    "liate": "1.0",
    "a2a": "1.0",
    "otlp": "1.0",
}

_SEMVER_RE = re.compile(
    r"^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$"
)
_NUMERIC_IDENT_RE = re.compile(r"^(0|[1-9]\d*)$")


def parse_semver(version: str) -> Optional[Dict[str, Any]]:
    """Strictly parses a SemVer 2.0.0 string, returning None when malformed."""
    if not isinstance(version, str):
        return None
    trimmed = version.strip()
    match = _SEMVER_RE.match(trimmed)
    if not match:
        return None

    prerelease: List[str] = match.group(4).split(".") if match.group(4) else []
    for ident in prerelease:
        if ident.isdigit() and not _NUMERIC_IDENT_RE.match(ident):
            return None

    return {
        "major": int(match.group(1)),
        "minor": int(match.group(2)),
        "patch": int(match.group(3)),
        "prerelease": prerelease,
        "build": match.group(5),
        "raw": trimmed[1:] if trimmed.startswith("v") else trimmed,
    }


def is_valid_semver(version: str) -> bool:
    """Returns True when the provided string is a valid SemVer 2.0.0 identifier."""
    return parse_semver(version) is not None


def compare_semver(a: str, b: str) -> int:
    """Compares two SemVer 2.0.0 strings (-1, 0, or 1), raising ValueError on invalid input."""
    pa = parse_semver(a)
    if pa is None:
        raise ValueError(f"[Liate Version Error]: Invalid SemVer string '{a}'.")
    pb = parse_semver(b)
    if pb is None:
        raise ValueError(f"[Liate Version Error]: Invalid SemVer string '{b}'.")

    for field in ("major", "minor", "patch"):
        if pa[field] != pb[field]:
            return -1 if pa[field] < pb[field] else 1

    a_pre: List[str] = pa["prerelease"]
    b_pre: List[str] = pb["prerelease"]
    if not a_pre and not b_pre:
        return 0
    if not a_pre:
        return 1
    if not b_pre:
        return -1

    for idx in range(max(len(a_pre), len(b_pre))):
        if idx >= len(a_pre):
            return -1
        if idx >= len(b_pre):
            return 1
        ai, bi = a_pre[idx], b_pre[idx]
        if ai == bi:
            continue
        a_num = bool(_NUMERIC_IDENT_RE.match(ai))
        b_num = bool(_NUMERIC_IDENT_RE.match(bi))
        if a_num and b_num:
            return -1 if int(ai) < int(bi) else 1
        if a_num != b_num:
            return -1 if a_num else 1
        return -1 if ai < bi else 1

    return 0


def satisfies_min_version(minimum: str, current: str = __version__) -> bool:
    """Returns True if `current` meets or exceeds `minimum` SemVer."""
    return compare_semver(current, minimum) >= 0


def _matches_clause(current: str, clause: str) -> bool:
    match = re.match(r"^(>=|<=|>|<|=|\^|~)?(.+)$", clause.strip())
    if not match:
        raise ValueError(f"[Liate Version Error]: Invalid version range clause '{clause}'.")
    op = match.group(1) or "="
    target = match.group(2).strip()
    parsed = parse_semver(target)
    if parsed is None:
        raise ValueError(f"[Liate Version Error]: Invalid SemVer in range clause '{clause}'.")

    cmp_val = compare_semver(current, parsed["raw"])
    if op == "=":
        return cmp_val == 0
    if op == ">=":
        return cmp_val >= 0
    if op == ">":
        return cmp_val > 0
    if op == "<=":
        return cmp_val <= 0
    if op == "<":
        return cmp_val < 0
    if op == "~":
        upper = f"{parsed['major']}.{parsed['minor'] + 1}.0"
        return cmp_val >= 0 and compare_semver(current, upper) < 0
    if op == "^":
        if parsed["major"] > 0:
            upper = f"{parsed['major'] + 1}.0.0"
        elif parsed["minor"] > 0:
            upper = f"0.{parsed['minor'] + 1}.0"
        else:
            upper = f"0.0.{parsed['patch'] + 1}"
        return cmp_val >= 0 and compare_semver(current, upper) < 0
    raise ValueError(f"[Liate Version Error]: Unsupported comparator '{op}'.")


def satisfies_version_range(current: str, range_expr: str) -> bool:
    """Evaluates a SemVer range (`>=0.5.0 <1.0.0`, `^0.5.0`, `~0.5.0`, or `0.5.0`)."""
    if not isinstance(range_expr, str) or not range_expr.strip():
        raise ValueError("[Liate Version Error]: Version range cannot be empty.")
    clauses = [c for c in re.split(r"[\s,]+", range_expr.strip()) if c]
    if not clauses:
        raise ValueError("[Liate Version Error]: Version range cannot be empty.")
    return all(_matches_clause(current, clause) for clause in clauses)


def assert_min_version(requirement: str, subject: str = "agent", current: str = __version__) -> None:
    """Enforces an agent or plugin version constraint against `current` (defaults to `__version__`)."""
    trimmed = requirement.strip() if isinstance(requirement, str) else ""
    if not trimmed:
        raise ValueError(f"[Liate Version Error]: Empty version requirement declared for {subject}.")

    has_op = bool(re.match(r"^(>=|<=|>|<|=|\^|~)", trimmed) or re.search(r"[\s,]", trimmed))
    ok = satisfies_version_range(current, trimmed) if has_op else satisfies_min_version(trimmed, current)
    if not ok:
        expected = trimmed if has_op else f">={trimmed}"
        raise RuntimeError(
            f"[Liate Version Error]: {subject} requires {PACKAGE_NAME} {expected}, but runtime is v{current}."
        )


def detect_runtime_environment() -> Dict[str, Optional[str]]:
    """Returns Python implementation and version metadata."""
    impl = platform.python_implementation().lower() or "python"
    return {
        "runtime": impl,
        "runtimeVersion": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
    }


def get_user_agent(component: Optional[str] = None) -> str:
    """Formats an HTTP User-Agent header string carrying SDK version and Python runtime."""
    rt = detect_runtime_environment()
    tag = f"{rt['runtime']}/{rt['runtimeVersion']}" if rt["runtimeVersion"] else str(rt["runtime"])
    suffix = f" {component.strip()}" if component else ""
    return f"OpenLiate-Python/{__version__}{suffix} ({tag})"


def get_version_info() -> Dict[str, Any]:
    """Returns full SDK version, parsed SemVer components, Python runtime, and protocol versions."""
    semver = parse_semver(__version__)
    if semver is None:
        raise RuntimeError(f"[Liate Version Error]: Corrupt internal __version__ constant '{__version__}'.")
    rt = detect_runtime_environment()
    return {
        "name": PACKAGE_NAME,
        "version": __version__,
        "semver": semver,
        "runtime": rt["runtime"],
        "runtimeVersion": rt["runtimeVersion"],
        "specVersion": LIATE_SPEC_VERSION,
        "protocols": dict(PROTOCOL_VERSIONS),
        "userAgent": get_user_agent(),
    }


def format_version_banner(verbose: bool = False) -> str:
    """Formats a human-readable version banner for diagnostics."""
    info = get_version_info()
    rt = f"{info['runtime']}/{info['runtimeVersion']}" if info["runtimeVersion"] else info["runtime"]
    if not verbose:
        return f"Liate Python v{info['version']} ({rt})"
    p = info["protocols"]
    return f"Liate Python v{info['version']} ({info['name']}) | runtime: {rt} | spec: L·I·A·T·E v{info['specVersion']} | A2A v{p['a2a']}"
