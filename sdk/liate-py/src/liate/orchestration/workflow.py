"""
Layer [A] Python OOP Workflow Builder & Deterministic Durable Workflow Runner.
"""
from typing import Any, Callable, Dict, List, Optional, Union
import time

from ..checkpoint import DurableRunStore
from .executor import execute_step_spec, with_retries
from .step import Step, _normalize_runtime_step, _serialize
from .template import _utc_now


class Workflow:
    """Fluent Python OOP Workflow builder supporting declarative specs and native Python callables."""

    def __init__(self, steps: Optional[List[Union[Step, Dict[str, Any], Callable[..., Any], str]]] = None):
        self._raw_steps: List[Any] = []
        self.steps: List[Dict[str, Any]] = []
        for s in (steps or []):
            self.add(s)

    def add(self, step: Union[Step, Dict[str, Any], Callable[..., Any], str]) -> "Workflow":
        self._raw_steps.append(step)
        self.steps.append(_serialize(step))
        return self

    def then(
        self,
        step_or_id: Union[Step, Dict[str, Any], Callable[..., Any], str],
        handler_or_prompt: Optional[Union[Callable[..., Any], str]] = None,
        model_tag: Optional[str] = None,
        retries: Optional[int] = None,
    ) -> "Workflow":
        if isinstance(step_or_id, str) and handler_or_prompt is not None:
            if callable(handler_or_prompt):
                return self.fn(step_or_id, handler_or_prompt, retries=retries)
            return self.agent(step_or_id, handler_or_prompt, model_tag=model_tag, retries=retries)
        return self.add(step_or_id)

    def agent(self, step_id: str, prompt: str, model_tag: Optional[str] = None, retries: Optional[int] = None) -> "Workflow":
        return self.add(Step.agent(step_id, prompt, model_tag=model_tag, retries=retries))

    def subagent(self, step_id: str, sub_agent: str, prompt: Optional[str] = None, model_tag: Optional[str] = None) -> "Workflow":
        return self.add(Step.subagent(step_id, sub_agent, prompt=prompt, model_tag=model_tag))

    def tool(self, step_id: str, tool: str, args: Optional[Dict[str, Any]] = None, retries: Optional[int] = None) -> "Workflow":
        return self.add(Step.tool(step_id, tool, args=args, retries=retries))

    def fn(self, step_id: str, handler: Callable[[Dict[str, Any]], Any], retries: Optional[int] = None) -> "Workflow":
        return self.add(Step.fn(step_id, handler, retries=retries))

    def parallel(self, step_id: str, steps: List[Union[Step, Dict[str, Any], Callable[..., Any], str]]) -> "Workflow":
        return self.add(Step.parallel(step_id, steps))

    def branch(
        self,
        step_id: str,
        condition: Union[str, Callable[..., Any]],
        cases: Dict[str, List[Union[Step, Dict[str, Any], Callable[..., Any], str]]],
        default_case: Optional[List[Union[Step, Dict[str, Any], Callable[..., Any], str]]] = None,
    ) -> "Workflow":
        return self.add(Step.branch(step_id, condition, cases, default_case))

    def sleep(self, step_id: str, sleep_ms: int) -> "Workflow":
        return self.add(Step.sleep(step_id, sleep_ms))

    def to_runtime_steps(self) -> List[Dict[str, Any]]:
        return [_normalize_runtime_step(s) for s in self._raw_steps]

    def to_dict(self) -> List[Dict[str, Any]]:
        return list(self.steps)


class WorkflowRunner:
    """Layer [A] Python Deterministic & Durable Workflow Runner."""

    @staticmethod
    def execute(
        steps_input: Union[Workflow, List[Any]],
        input_text: str,
        ctx: Dict[str, Any],
        options: Optional[Dict[str, Any]] = None,
        on_step_output: Optional[Callable[[str, Dict[str, Any]], None]] = None,
    ) -> Dict[str, Any]:
        started = time.time()
        opts = options or {}
        steps = steps_input.to_runtime_steps() if isinstance(steps_input, Workflow) else [_normalize_runtime_step(s) for s in steps_input]
        store: Optional[DurableRunStore] = opts.get("durableStore") or ctx.get("durableStore")
        if store is None and opts.get("durable"):
            store = DurableRunStore(opts["durable"] if isinstance(opts["durable"], str) else ".liate/durable.db")

        run_record: Optional[Dict[str, Any]] = None
        state: Dict[str, Any] = {
            "input": input_text,
            "prev": input_text,
            "steps": {},
            "nodes": {},
            "sharedState": {},
            "agentSteps": [],
            "modelUsed": opts.get("model", ctx.get("model", "workflow")),
        }

        if store is not None:
            rid = opts.get("runId")
            if rid:
                existing = store.get_run(rid)
                if existing:
                    run_record = store.update_run_status(existing["runId"], "running")
                    if existing.get("input") and not state["input"]:
                        state["input"] = existing["input"]
                    if isinstance(existing.get("sharedState"), dict):
                        state["sharedState"].update(existing["sharedState"])
                    for sid, rec in existing.get("stepOutputs", {}).items():
                        out = {"text": rec["output"], "data": rec.get("data")}
                        state["steps"][sid] = out
                        state["prev"] = rec["output"]
                        if on_step_output:
                            on_step_output(sid, out)
                        state["agentSteps"].append({
                            "step": len(state["agentSteps"]) + 1,
                            "thought": f"Workflow step '{sid}' ({rec['type']}) [restored]",
                            "output": rec["output"],
                        })
                elif opts.get("resumeOnly"):
                    raise RuntimeError(f"[Liate Durable Error]: Workflow run '{rid}' not found in DurableRunStore.")
            elif opts.get("resumeOnly"):
                raise RuntimeError("[Liate Durable Error]: Cannot resume workflow without a runId.")
            if run_record is None:
                run_record = store.create_run(ctx.get("agentName", "agent"), state["input"], rid)
        elif opts.get("resumeOnly"):
            raise RuntimeError("[Liate Durable Error]: Cannot resume workflow without a durable store.")

        def _run_seq(seq: List[Dict[str, Any]], st: Dict[str, Any], prefix: str) -> None:
            for i, step in enumerate(seq):
                sid = step.get("id") or f"{prefix}step_{i}"
                stype = step.get("type") or ("fn" if callable(step.get("fn")) else "agent")
                if sid in st["steps"]:
                    st["prev"] = st["steps"][sid]["text"]
                    if on_step_output:
                        on_step_output(sid, st["steps"][sid])
                    continue
                retries = max(0, int(step.get("retries") or 0))
                result = with_retries(retries, lambda s=step, id_=sid: execute_step_spec(
                    s, id_, st, ctx, opts, lambda nested, ns, npref: _run_seq(nested, ns, npref)
                ))
                st["steps"][sid] = result
                st["prev"] = result["text"]
                if on_step_output:
                    on_step_output(sid, result)
                st["agentSteps"].append({
                    "step": len(st["agentSteps"]) + 1,
                    "thought": f"Workflow step '{sid}' ({stype})",
                    "output": result["text"],
                })
                if store is not None and run_record is not None:
                    store.save_step_result(
                        run_record["runId"],
                        i,
                        {
                            "stepId": sid,
                            "type": stype,
                            "output": result["text"],
                            "data": result.get("data"),
                            "completedAt": _utc_now(),
                        },
                        dict(st["sharedState"]),
                    )

        try:
            _run_seq(steps, state, "")
            if store is not None and run_record is not None:
                store.update_run_status(
                    run_record["runId"],
                    "completed",
                    final_output=state["prev"],
                    shared_state=dict(state["sharedState"]),
                )
            return {
                "text": state["prev"],
                "data": state["sharedState"] if state["sharedState"] else None,
                "steps": state["agentSteps"],
                "totalSteps": len(state["agentSteps"]),
                "model": state["modelUsed"],
                "durationMs": (time.time() - started) * 1000.0,
                "finishReason": "stop",
                "runId": run_record["runId"] if run_record else None,
                "stepOutputs": state["steps"],
            }
        except Exception as err:
            if store is not None and run_record is not None:
                store.update_run_status(
                    run_record["runId"],
                    "failed",
                    error=str(err),
                    shared_state=dict(state["sharedState"]),
                )
            raise
