"""
Shared constants, template interpolation, argument resolution, and condition evaluation
for LIATE Layer [A] Python orchestration engines.
"""
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Optional, Union
import json
import re

END = "__end__"
PLAN_APPROVAL_TOOL = "__liate_approve_plan__"
PLAN_CHECKPOINT_MARKER = "[LIATE_PLAN_CHECKPOINT]"


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _lookup_state_value(expr: str, state: Dict[str, Any]) -> Any:
    if expr == "input":
        return state.get("input", "")
    if expr == "prev":
        return state.get("prev", "")

    parts = expr.split(".")
    root = parts[0]
    if root in ("steps", "nodes"):
        mapping = state["steps"] if root == "steps" else state["nodes"]
        if len(parts) < 2:
            return ""
        cur: Any = mapping.get(parts[1])
        if len(parts) == 2:
            return cur.get("text", "") if isinstance(cur, dict) else ""
        for p in parts[2:]:
            if isinstance(cur, dict):
                cur = cur.get(p)
            else:
                cur = getattr(cur, p, None)
            if cur is None:
                return ""
        return cur

    if root == "state":
        cur = state.get("sharedState", {})
        for p in parts[1:]:
            if isinstance(cur, dict):
                cur = cur.get(p)
            else:
                cur = getattr(cur, p, None)
            if cur is None:
                return ""
        return cur
    return ""


def interpolate_template(template: str, state: Dict[str, Any]) -> str:
    def _repl(match: re.Match) -> str:
        val = _lookup_state_value(match.group(1).strip(), state)
        if val is None:
            return ""
        return val if isinstance(val, str) else json.dumps(val)

    return re.sub(r"\{\{\s*([^}]+)\s*\}\}", _repl, template)


def resolve_args(args: Optional[Dict[str, Any]], state: Dict[str, Any]) -> Dict[str, Any]:
    if not args:
        return {}
    out: Dict[str, Any] = {}
    for k, v in args.items():
        if isinstance(v, str):
            out[k] = interpolate_template(v, state)
        elif isinstance(v, dict):
            out[k] = resolve_args(v, state)
        else:
            out[k] = v
    return out


def _strip_quotes(val: str) -> str:
    trimmed = val.strip()
    if (trimmed.startswith("'") and trimmed.endswith("'")) or (
        trimmed.startswith('"') and trimmed.endswith('"')
    ):
        return trimmed[1:-1]
    return trimmed


def evaluate_condition(condition: Optional[Union[str, Callable[..., Any]]], state: Dict[str, Any]) -> str:
    if not condition:
        return "default"
    if callable(condition):
        outcome = condition(
            {
                "input": state["input"],
                "prev": state["prev"],
                "steps": state["steps"],
                "nodes": state["nodes"],
                "state": state["sharedState"],
            }
        )
        if isinstance(outcome, bool):
            return "true" if outcome else "false"
        return str(outcome)

    expr = interpolate_template(str(condition), state).strip()
    if not expr:
        return "default"

    m_contains = re.match(r"^([\s\S]+?)\s+(?:contains|includes)\s+([\s\S]+)$", expr, flags=re.IGNORECASE)
    if m_contains:
        left = _strip_quotes(m_contains.group(1))
        right = _strip_quotes(m_contains.group(2))
        return "true" if right in left else "false"

    m_cmp = re.match(r"^([\s\S]+?)\s*(===|==|!==|!=|>=|<=|>|<)\s*([\s\S]+)$", expr)
    if m_cmp:
        left_raw = _strip_quotes(m_cmp.group(1))
        op = m_cmp.group(2)
        right_raw = _strip_quotes(m_cmp.group(3))
        numeric = False
        left_num = 0.0
        right_num = 0.0
        try:
            if left_raw != "" and right_raw != "":
                left_num = float(left_raw)
                right_num = float(right_raw)
                numeric = True
        except ValueError:
            numeric = False

        ok = False
        if op in ("===", "=="):
            ok = (left_num == right_num) if numeric else (left_raw == right_raw)
        elif op in ("!==", "!="):
            ok = (left_num != right_num) if numeric else (left_raw != right_raw)
        elif op == ">=" and numeric:
            ok = left_num >= right_num
        elif op == "<=" and numeric:
            ok = left_num <= right_num
        elif op == ">" and numeric:
            ok = left_num > right_num
        elif op == "<" and numeric:
            ok = left_num < right_num
        return "true" if ok else "false"

    return expr
