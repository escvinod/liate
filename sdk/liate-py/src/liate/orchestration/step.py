"""
Layer [A] Python OOP Step builder, base class, and step normalization helpers.
"""
from typing import Any, Callable, Dict, List, Optional, Union


def _serialize(obj: Any) -> Any:
    if isinstance(obj, Step):
        return obj.to_dict()
    if hasattr(obj, "to_dict") and callable(obj.to_dict):
        return obj.to_dict()
    if isinstance(obj, str):
        return {"type": "agent", "prompt": obj}
    if callable(obj):
        return {"type": "fn", "name": getattr(obj, "__name__", "fn")}
    if isinstance(obj, dict):
        return {k: _serialize(v) for k, v in obj.items() if k != "fn" and not callable(v)}
    if isinstance(obj, list):
        return [_serialize(x) for x in obj]
    return obj


def _normalize_runtime_step(obj: Any) -> Dict[str, Any]:
    if isinstance(obj, Step):
        return obj.to_runtime_dict()
    if isinstance(obj, str):
        return {"type": "agent", "prompt": obj}
    if callable(obj):
        return {"type": "fn", "fn": obj}
    if isinstance(obj, dict):
        out = dict(obj)
        if "steps" in out and isinstance(out["steps"], list):
            out["steps"] = [_normalize_runtime_step(s) for s in out["steps"]]
        if "cases" in out and isinstance(out["cases"], dict):
            out["cases"] = {k: [_normalize_runtime_step(s) for s in v] for k, v in out["cases"].items()}
        if "defaultCase" in out and isinstance(out["defaultCase"], list):
            out["defaultCase"] = [_normalize_runtime_step(s) for s in out["defaultCase"]]
        return out
    if hasattr(obj, "to_runtime_dict") and callable(obj.to_runtime_dict):
        return obj.to_runtime_dict()
    if hasattr(obj, "to_dict") and callable(obj.to_dict):
        return obj.to_dict()
    return {"type": "agent", "prompt": str(obj)}


class Step:
    """
    First-class Python OOP Step builder & base class (`class MyStep(Step): def run(self, ctx)`).
    Serializes declaratively for HTTP transport and runs natively when callbacks exist.
    """
    id: Optional[str] = None

    def __init__(self, spec: Optional[Dict[str, Any]] = None, **kwargs: Any):
        data = dict(spec or {})
        data.update(kwargs)
        if "id" not in data and getattr(self.__class__, "id", None):
            data["id"] = self.__class__.id
        self._fn: Optional[Callable[..., Any]] = data.pop("fn", None)
        self.spec = data

    def run(self, ctx: Dict[str, Any]) -> Any:
        """Override in subclasses (`class CustomStep(Step): def run(self, ctx): ...`)."""
        return ctx.get("prev", "")

    @classmethod
    def agent(
        cls,
        step_id: str,
        prompt: Optional[str] = None,
        model_tag: Optional[str] = None,
        retries: Optional[int] = None,
    ) -> "Step":
        if prompt is None:
            spec: Dict[str, Any] = {"type": "agent", "prompt": step_id}
        else:
            spec = {"id": step_id, "type": "agent", "prompt": prompt}
        if model_tag:
            spec["modelTag"] = model_tag
        if retries is not None:
            spec["retries"] = retries
        return cls(spec)

    @classmethod
    def subagent(
        cls,
        step_id: str,
        sub_agent: str,
        prompt: Optional[str] = None,
        model_tag: Optional[str] = None,
        retries: Optional[int] = None,
    ) -> "Step":
        spec: Dict[str, Any] = {"id": step_id, "type": "subagent", "subAgent": sub_agent}
        if prompt is not None:
            spec["prompt"] = prompt
        if model_tag:
            spec["modelTag"] = model_tag
        if retries is not None:
            spec["retries"] = retries
        return cls(spec)

    @classmethod
    def tool(
        cls,
        step_id: str,
        tool: str,
        args: Optional[Dict[str, Any]] = None,
        retries: Optional[int] = None,
    ) -> "Step":
        spec: Dict[str, Any] = {"id": step_id, "type": "tool", "tool": tool}
        if args is not None:
            spec["args"] = args
        if retries is not None:
            spec["retries"] = retries
        return cls(spec)

    @classmethod
    def fn(
        cls,
        step_id: str,
        handler: Callable[[Dict[str, Any]], Any],
        retries: Optional[int] = None,
    ) -> "Step":
        spec: Dict[str, Any] = {"id": step_id, "type": "fn", "fn": handler}
        if retries is not None:
            spec["retries"] = retries
        return cls(spec)

    @classmethod
    def parallel(
        cls,
        step_id: str,
        steps: List[Union["Step", Dict[str, Any], Callable[..., Any], str]],
    ) -> "Step":
        return cls({"id": step_id, "type": "parallel", "steps": list(steps)})

    @classmethod
    def branch(
        cls,
        step_id: str,
        condition: Union[str, Callable[..., Any]],
        cases: Dict[str, List[Union["Step", Dict[str, Any], Callable[..., Any], str]]],
        default_case: Optional[List[Union["Step", Dict[str, Any], Callable[..., Any], str]]] = None,
    ) -> "Step":
        spec: Dict[str, Any] = {
            "id": step_id,
            "type": "branch",
            "condition": condition,
            "cases": {k: list(v) for k, v in cases.items()},
        }
        if default_case is not None:
            spec["defaultCase"] = list(default_case)
        return cls(spec)

    @classmethod
    def sleep(cls, step_id: str, sleep_ms: int) -> "Step":
        return cls({"id": step_id, "type": "sleep", "sleepMs": sleep_ms})

    def to_runtime_dict(self) -> Dict[str, Any]:
        spec = dict(self.spec)
        fn = self._fn or (self.run if type(self).run is not Step.run else None)
        if fn is not None:
            spec["type"] = "fn"
            spec["fn"] = fn
        if "steps" in spec and isinstance(spec["steps"], list):
            spec["steps"] = [_normalize_runtime_step(s) for s in spec["steps"]]
        if "cases" in spec and isinstance(spec["cases"], dict):
            spec["cases"] = {k: [_normalize_runtime_step(s) for s in v] for k, v in spec["cases"].items()}
        if "defaultCase" in spec and isinstance(spec["defaultCase"], list):
            spec["defaultCase"] = [_normalize_runtime_step(s) for s in spec["defaultCase"]]
        return spec

    def to_dict(self) -> Dict[str, Any]:
        return _serialize(self.spec)
