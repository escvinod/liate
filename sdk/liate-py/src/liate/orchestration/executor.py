"""
Layer [A] shared step execution engine, retry helper, and local-callable detection.
"""
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Dict, List, Optional
import json
import re
import time

from .step import Step, _normalize_runtime_step
from .template import evaluate_condition, interpolate_template, resolve_args


def has_local_callables(obj: Any) -> bool:
    """Returns True if a Step/Workflow/DAG/Graph/Plan/MultiAgent contains native Python callables or runnable agents."""
    from .dag import DAG
    from .graph import Graph
    from .multi_agent import MultiAgent
    from .plan import Plan
    from .workflow import Workflow

    if callable(obj) and not isinstance(obj, (type, Step, Workflow, DAG, Graph, Plan, MultiAgent)):
        return True
    if isinstance(obj, MultiAgent):
        targets = [*obj.agents.values(), obj.supervisor_target, obj.moderator_target, obj.synthesizer_target]
        for target in targets:
            if target is None or isinstance(target, str):
                continue
            if callable(target) or callable(getattr(target, "run", None)) or has_local_callables(target):
                return True
        return False
    if isinstance(obj, Step):
        if callable(getattr(obj, "_fn", None)) or type(obj).run is not Step.run:
            return True
        spec = obj.spec
        return has_local_callables(spec)
    if isinstance(obj, Workflow):
        return any(has_local_callables(s) for s in obj._raw_steps)
    if isinstance(obj, DAG):
        return any(has_local_callables(v) for v in obj._raw_nodes.values())
    if isinstance(obj, Graph):
        return any(has_local_callables(v) for v in obj._raw_nodes.values()) or any(
            has_local_callables(e) for e in obj._raw_edges
        )
    if isinstance(obj, Plan):
        return any(has_local_callables(s) for s in obj._raw_steps)
    if isinstance(obj, list):
        return any(has_local_callables(item) for item in obj)
    if isinstance(obj, dict):
        if callable(obj.get("fn")) or callable(obj.get("condition")) or callable(obj.get("when")):
            return True
        return any(has_local_callables(v) for v in obj.values())
    return False


def with_retries(retries: int, fn: Callable[[], Any]) -> Any:
    attempt = 0
    last_err: Optional[BaseException] = None
    while attempt <= retries:
        try:
            return fn()
        except Exception as err:
            last_err = err
            if attempt == retries:
                break
            time.sleep(min(0.25 * (2 ** attempt), 2.0))
            attempt += 1
    assert last_err is not None
    raise last_err


def _normalize_step_output(raw: Any, fallback_text: str) -> Dict[str, Any]:
    if raw is None:
        return {"text": fallback_text}
    if isinstance(raw, str):
        return {"text": raw}
    if isinstance(raw, dict):
        has_text = isinstance(raw.get("text"), str)
        text = raw["text"] if has_text else json.dumps(raw)
        data = raw["data"] if "data" in raw else (None if has_text else raw)
        state_patch = raw.get("state") if isinstance(raw.get("state"), dict) else None
        return {"text": text, "data": data, "state_patch": state_patch}
    return {"text": str(raw)}


def _resolve_agent_step_prompt(
    raw_prompt: Optional[str],
    interpolated: str,
    state: Dict[str, Any],
) -> str:
    if not raw_prompt:
        return interpolated
    has_prior_ref = bool(re.search(r"\{\{\s*(?:prev|steps\.|nodes\.)", raw_prompt))
    has_prior = bool(state.get("steps") or state.get("nodes"))
    if has_prior and not has_prior_ref and state.get("prev"):
        return f"{interpolated}\n\n[Previous Step Output]:\n{state['prev']}"
    return interpolated


def execute_step_spec(
    raw_step: Any,
    step_id: str,
    state: Dict[str, Any],
    ctx: Dict[str, Any],
    options: Optional[Dict[str, Any]] = None,
    run_nested_sequence: Optional[Callable[[List[Dict[str, Any]], Dict[str, Any], str], None]] = None,
) -> Dict[str, Any]:
    step = _normalize_runtime_step(raw_step)
    step_type = step.get("type") or (
        "fn" if callable(step.get("fn")) else "subagent" if step.get("subAgent") else "tool" if step.get("tool") else "agent"
    )
    prompt = interpolate_template(step["prompt"], state) if step.get("prompt") else state["prev"]

    if step_type == "fn":
        fn = step.get("fn")
        if not callable(fn):
            raise RuntimeError(f"[Liate Orchestration Error]: Step '{step_id}' has type 'fn' without callable.")
        tools_map = ctx.get("tools", {})

        def _call_tool(tool_name: str, args: Optional[Dict[str, Any]] = None) -> Any:
            t = tools_map.get(tool_name)
            if not callable(t):
                raise RuntimeError(f"[Liate Workflow Error]: Local Python tool '{tool_name}' not found in Layer [T].")
            return t(args or {})

        exec_ctx = {
            "input": state["input"],
            "prev": state["prev"],
            "steps": state["steps"],
            "nodes": state["nodes"],
            "state": state["sharedState"],
            "agentName": ctx.get("agentName", "agent"),
            "callTool": _call_tool,
            "call_tool": _call_tool,
            "runAgent": lambda p, opts=None: ctx["run_agent"](p, {**(options or {}), **(opts or {}), "bypassWorkflow": True, "bypassDAG": True, "bypassGraph": True, "bypassPlan": True}),
            "run_agent": lambda p, opts=None: ctx["run_agent"](p, {**(options or {}), **(opts or {}), "bypassWorkflow": True, "bypassDAG": True, "bypassGraph": True, "bypassPlan": True}),
            "runSubAgent": lambda name, p, opts=None: ctx["run_subagent"](name, p, {**(options or {}), **(opts or {}), "bypassWorkflow": True, "bypassDAG": True, "bypassGraph": True, "bypassPlan": True}),
            "run_subagent": lambda name, p, opts=None: ctx["run_subagent"](name, p, {**(options or {}), **(opts or {}), "bypassWorkflow": True, "bypassDAG": True, "bypassGraph": True, "bypassPlan": True}),
        }
        parsed = _normalize_step_output(fn(exec_ctx), state["prev"])
        if parsed.get("state_patch"):
            state["sharedState"].update(parsed["state_patch"])
        return {"text": parsed["text"], "data": parsed.get("data")}

    if step_type == "sleep":
        ms = max(0, int(step.get("sleepMs") or 0))
        if ms > 0:
            time.sleep(ms / 1000.0)
        return {"text": state["prev"], "data": {"sleptMs": ms}}

    if step_type == "tool":
        tool_name = step.get("tool")
        if not tool_name:
            raise RuntimeError(f"[Liate Workflow Error]: Step '{step_id}' has type 'tool' without 'tool' name.")
        tools_map = ctx.get("tools", {})
        resolved_args = resolve_args(step.get("args"), state)
        t = tools_map.get(tool_name)
        if callable(t):
            raw = t(resolved_args)
            text = raw if isinstance(raw, str) else json.dumps(raw)
            return {"text": text, "data": raw}
        if "run_tool" in ctx and callable(ctx["run_tool"]):
            raw = ctx["run_tool"](tool_name, resolved_args)
            text = raw if isinstance(raw, str) else json.dumps(raw)
            return {"text": text, "data": raw}
        raise RuntimeError(f"[Liate Workflow Error]: Tool '{tool_name}' not found in Layer [T].")

    if step_type == "subagent":
        sub_name = step.get("subAgent")
        if not sub_name:
            raise RuntimeError(f"[Liate Workflow Error]: Step '{step_id}' has type 'subagent' without 'subAgent'.")
        effective = _resolve_agent_step_prompt(step.get("prompt"), prompt, state)
        res = ctx["run_subagent"](sub_name, effective, {
            **(options or {}),
            "modelTag": step.get("modelTag") or (options or {}).get("modelTag"),
            "bypassWorkflow": True,
            "bypassGraph": True,
            "bypassPlan": True,
            "bypassTeam": True,
        })
        state["modelUsed"] = res.get("model", state["modelUsed"])
        return {"text": res.get("text", ""), "data": res.get("data")}

    if step_type == "parallel":
        branches = step.get("steps") or []
        base_prev = state["prev"]

        def _run_branch(idx: int, branch: Any) -> Dict[str, Any]:
            bid = (branch.get("id") if isinstance(branch, dict) else getattr(branch, "id", None)) or f"{step_id}_b{idx}"
            bstate = dict(state)
            bstate["prev"] = base_prev
            retries = max(0, int((branch.get("retries") if isinstance(branch, dict) else 0) or 0))
            res = with_retries(retries, lambda: execute_step_spec(branch, bid, bstate, ctx, options, run_nested_sequence))
            if bstate.get("modelUsed") and bstate["modelUsed"] != state["modelUsed"]:
                state["modelUsed"] = bstate["modelUsed"]
            return res

        with ThreadPoolExecutor(max_workers=max(1, len(branches))) as pool:
            futures = [pool.submit(_run_branch, i, b) for i, b in enumerate(branches)]
            results = [f.result() for f in futures]

        combined: Dict[str, Any] = {}
        for idx, b in enumerate(branches):
            key = (b.get("id") if isinstance(b, dict) else getattr(b, "id", None)) or f"branch_{idx}"
            combined[key] = results[idx]["text"]
            state["steps"][key] = results[idx]
        return {"text": json.dumps(combined), "data": combined}

    if step_type == "branch":
        branch_key = evaluate_condition(step.get("condition"), state)
        cases = step.get("cases") or {}
        target_steps = cases.get(branch_key) if branch_key in cases else (step.get("defaultCase") or [])
        if not target_steps:
            return {"text": state["prev"], "data": {"branch": branch_key}}
        if run_nested_sequence is None:
            last: Dict[str, Any] = {"text": state["prev"]}
            for idx, sub in enumerate(target_steps):
                sub_norm = _normalize_runtime_step(sub)
                sub_id = sub_norm.get("id") or f"{step_id}_{branch_key}_{idx}"
                retries = max(0, int(sub_norm.get("retries") or 0))
                last = with_retries(retries, lambda s=sub_norm, sid=sub_id: execute_step_spec(s, sid, state, ctx, options))
                state["steps"][sub_id] = last
                state["prev"] = last["text"]
            return {"text": state["prev"], "data": {"branch": branch_key, "last": last.get("data")}}
        run_nested_sequence(target_steps, state, f"{step_id}_{branch_key}_")
        return {"text": state["prev"], "data": {"branch": branch_key}}

    effective = _resolve_agent_step_prompt(step.get("prompt"), prompt, state)
    res = ctx["run_agent"](effective, {
        **(options or {}),
        "modelTag": step.get("modelTag") or (options or {}).get("modelTag"),
        "bypassWorkflow": True,
        "bypassDAG": True,
        "bypassGraph": True,
        "bypassPlan": True,
        "bypassTeam": True,
    })
    state["modelUsed"] = res.get("model", state["modelUsed"])
    return {"text": res.get("text", ""), "data": res.get("data")}
