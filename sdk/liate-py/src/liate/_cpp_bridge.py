"""
Thin ctypes FFI Bridge to the native Liate C++23 + Rust Engine (`liate.dll` / `libliate.so` / `libliate.dylib`).
Eliminates Python runtime drift by delegating AUM, OM, SemVer, DAG validation, and Agent runs
directly to C++23 `c_api.h` -> Rust (`aum` + `om` + `rmcp`).
"""
from __future__ import annotations

import ctypes
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, Optional

_LIB: Optional[ctypes.CDLL] = None
_LIB_ERROR: Optional[str] = None


def _candidate_library_paths() -> list[Path]:
    ext = "liate.dll" if sys.platform == "win32" else ("libliate.dylib" if sys.platform == "darwin" else "libliate.so")
    env_path = os.environ.get("LIATE_CPP_LIB")
    roots: list[Path] = []
    if env_path:
        roots.append(Path(env_path))
    here = Path(__file__).resolve()
    repo_root = here.parents[4] if len(here.parents) > 4 else here.parent
    roots.extend([
        repo_root / "build" / ext,
        repo_root / "build" / "cpp" / ext,
        repo_root / "dist" / "cpp" / ext,
        Path.cwd() / "build" / ext,
        Path.cwd() / "build" / "cpp" / ext,
        Path.cwd() / ext,
        here.parent / ext,
    ])
    return roots


def _load_library() -> ctypes.CDLL:
    global _LIB, _LIB_ERROR
    if _LIB is not None:
        return _LIB
    if _LIB_ERROR is not None:
        raise RuntimeError(_LIB_ERROR)

    if sys.platform == "win32":
        for dll_dir in [
            Path("C:/msys64/ucrt64/bin"),
            Path.cwd() / "build" / "cpp",
        ]:
            if dll_dir.is_dir():
                try:
                    os.add_dll_directory(str(dll_dir))
                except OSError:
                    pass

    for candidate in _candidate_library_paths():
        if candidate.is_file():
            try:
                if sys.platform == "win32":
                    try:
                        os.add_dll_directory(str(candidate.parent))
                    except OSError:
                        pass
                lib = ctypes.CDLL(str(candidate))
                lib.liate_cpp_version.restype = ctypes.c_char_p
                lib.liate_cpp_free_str.argtypes = [ctypes.c_void_p]
                lib.liate_cpp_free_str.restype = None

                for fn_name in (
                    "liate_cpp_aum_parse",
                    "liate_cpp_aum_normalize",
                    "liate_cpp_aum_resolve_env",
                    "liate_cpp_aum_validate_dag",
                    "liate_cpp_om_redact_secrets",
                    "liate_cpp_om_extract_json",
                ):
                    fn = getattr(lib, fn_name)
                    fn.argtypes = [ctypes.c_char_p]
                    fn.restype = ctypes.c_void_p

                lib.liate_cpp_aum_compare_semver.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
                lib.liate_cpp_aum_compare_semver.restype = ctypes.c_void_p

                lib.liate_agent_create.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
                lib.liate_agent_create.restype = ctypes.c_void_p
                lib.liate_agent_create_from_spec.argtypes = [ctypes.c_char_p]
                lib.liate_agent_create_from_spec.restype = ctypes.c_void_p
                lib.liate_agent_from_file.argtypes = [ctypes.c_char_p]
                lib.liate_agent_from_file.restype = ctypes.c_void_p
                lib.liate_agent_free.argtypes = [ctypes.c_void_p]
                lib.liate_agent_free.restype = None
                lib.liate_agent_run_json.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p]
                lib.liate_agent_run_json.restype = ctypes.c_void_p
                lib.liate_cpp_run_spec.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p]
                lib.liate_cpp_run_spec.restype = ctypes.c_void_p
                lib.liate_cpp_run_dag_json.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p]
                lib.liate_cpp_run_dag_json.restype = ctypes.c_void_p
                lib.liate_cpp_eval_sandbox_url.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
                lib.liate_cpp_eval_sandbox_url.restype = ctypes.c_void_p
                lib.liate_cpp_build_a2a_card.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
                lib.liate_cpp_build_a2a_card.restype = ctypes.c_void_p

                _LIB = lib
                return lib
            except OSError as exc:
                _LIB_ERROR = f"Failed loading {candidate}: {exc}"

    raise RuntimeError(
        _LIB_ERROR or "[Liate C++ Bridge]: Native C++23 library 'liate.dll' not found. Build 'cpp/' first."
    )


def _call_json_str(fn_name: str, payload: str) -> Any:
    lib = _load_library()
    fn = getattr(lib, fn_name)
    ptr = fn(payload.encode("utf-8"))
    if not ptr:
        raise RuntimeError(f"{fn_name} returned null pointer")
    try:
        raw = ctypes.cast(ptr, ctypes.c_char_p).value.decode("utf-8")
    finally:
        lib.liate_cpp_free_str(ptr)
    parsed = json.loads(raw)
    if not parsed.get("ok"):
        raise ValueError(parsed.get("error") or f"{fn_name} failed")
    return parsed.get("data")


def is_native_cpp_available() -> bool:
    try:
        _load_library()
        return True
    except RuntimeError:
        return False


def native_version() -> str:
    return _load_library().liate_cpp_version().decode("utf-8")


def _call_raw_json(ptr: Any, err_ctx: str) -> Dict[str, Any]:
    lib = _load_library()
    if not ptr:
        raise RuntimeError(f"{err_ctx} returned null")
    try:
        return json.loads(ctypes.cast(ptr, ctypes.c_char_p).value.decode("utf-8"))
    finally:
        lib.liate_cpp_free_str(ptr)


def cpp_aum_parse(source_or_json: str) -> Dict[str, Any]:
    return _call_json_str("liate_cpp_aum_parse", source_or_json)


def cpp_aum_normalize(module: Dict[str, Any]) -> Dict[str, Any]:
    return _call_json_str("liate_cpp_aum_normalize", json.dumps(module))


def cpp_aum_resolve_env(module: Dict[str, Any], env: Dict[str, str]) -> Dict[str, Any]:
    return _call_json_str("liate_cpp_aum_resolve_env", json.dumps({"module": module, "env": env}))


def cpp_aum_validate_dag(dag_spec: Dict[str, Any]) -> Dict[str, Any]:
    return _call_json_str("liate_cpp_aum_validate_dag", json.dumps(dag_spec))


def cpp_aum_compare_semver(a: str, b: str) -> int:
    lib = _load_library()
    res = _call_raw_json(
        lib.liate_cpp_aum_compare_semver(a.encode("utf-8"), b.encode("utf-8")),
        "liate_cpp_aum_compare_semver",
    )
    if not res.get("ok"):
        raise ValueError(res.get("error") or "Invalid SemVer comparison")
    return int(res["data"])


def cpp_om_redact(value: Any, secrets: list[str] | None = None) -> Any:
    return _call_json_str(
        "liate_cpp_om_redact_secrets",
        json.dumps({"value": value, "secrets": secrets or []}),
    )


def cpp_om_extract_json(raw: str) -> Any:
    return _call_json_str("liate_cpp_om_extract_json", raw)


def cpp_eval_sandbox_url(url: str, sandbox: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    lib = _load_library()
    return _call_raw_json(
        lib.liate_cpp_eval_sandbox_url(url.encode("utf-8"), json.dumps(sandbox or {}).encode("utf-8")),
        "liate_cpp_eval_sandbox_url",
    )


def cpp_build_a2a_card(spec: Dict[str, Any], base_url: str = "http://localhost:7071") -> Dict[str, Any]:
    lib = _load_library()
    res = _call_raw_json(
        lib.liate_cpp_build_a2a_card(json.dumps(spec).encode("utf-8"), base_url.encode("utf-8")),
        "liate_cpp_build_a2a_card",
    )
    if not res.get("ok"):
        raise ValueError(res.get("error") or "Failed to build A2A card")
    return res["data"]


def cpp_run_spec(spec: Dict[str, Any], prompt: str, model_tag: str = "") -> Dict[str, Any]:
    lib = _load_library()
    return _call_raw_json(
        lib.liate_cpp_run_spec(
            json.dumps(spec).encode("utf-8"),
            prompt.encode("utf-8"),
            model_tag.encode("utf-8") if model_tag else b"",
        ),
        "liate_cpp_run_spec",
    )


def cpp_run_dag(dag: Dict[str, Any], input_text: str = "", vars_dict: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    lib = _load_library()
    return _call_raw_json(
        lib.liate_cpp_run_dag_json(
            json.dumps(dag).encode("utf-8"),
            input_text.encode("utf-8"),
            json.dumps(vars_dict or {}).encode("utf-8"),
        ),
        "liate_cpp_run_dag_json",
    )


def cpp_run_agent_file(agent_path: str, prompt: str, model_tag: str = "") -> Dict[str, Any]:
    lib = _load_library()
    handle = lib.liate_agent_from_file(agent_path.encode("utf-8"))
    if not handle:
        raise ValueError(f"Failed to load agent from '{agent_path}' in native C++23 core")
    try:
        return _call_raw_json(
            lib.liate_agent_run_json(
                handle,
                prompt.encode("utf-8"),
                model_tag.encode("utf-8") if model_tag else b"",
            ),
            "liate_agent_run_json",
        )
    finally:
        lib.liate_agent_free(handle)
