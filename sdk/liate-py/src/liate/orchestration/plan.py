"""
Layer [A] Python Plan Builder & Plan-and-Execute Engine with HITL approval and replanning.
"""
from typing import Any, Callable, Dict, List, Optional, Union

from ..checkpoint import CheckpointStore, default_checkpoint_store
from .step import Step, _normalize_runtime_step, _serialize
from .template import PLAN_APPROVAL_TOOL, PLAN_CHECKPOINT_MARKER, _utc_now
from .workflow import Workflow, WorkflowRunner


class Plan:
    """First-class Python Plan builder & configuration."""

    def __init__(
        self,
        goal: str = "",
        steps: Optional[List[Union[Step, Dict[str, Any], Callable[..., Any], str]]] = None,
        config: Optional[Dict[str, Any]] = None,
    ):
        self.goal = goal
        self._raw_steps: List[Any] = list(steps or [])
        self.steps = [_serialize(s) for s in self._raw_steps]
        self.config = config

    @staticmethod
    def auto(
        max_plan_steps: int = 6,
        replan_on_failure: bool = True,
        max_replans: int = 1,
        require_approval: bool = False,
        model_tag: Optional[str] = None,
    ) -> Dict[str, Any]:
        cfg: Dict[str, Any] = {
            "enabled": True,
            "maxPlanSteps": max_plan_steps,
            "replanOnFailure": replan_on_failure,
            "maxReplans": max_replans,
            "requireApproval": require_approval,
        }
        if model_tag:
            cfg["modelTag"] = model_tag
        return cfg

    def add_step(self, step: Union[Step, Dict[str, Any], Callable[..., Any], str]) -> "Plan":
        self._raw_steps.append(step)
        self.steps.append(_serialize(step))
        return self

    def to_workflow(self) -> Workflow:
        return Workflow(self._raw_steps)

    def to_runtime_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "goal": self.goal,
            "steps": [_normalize_runtime_step(s) for s in self._raw_steps],
        }
        if self.config:
            out["config"] = dict(self.config)
        return out

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {"goal": self.goal, "steps": list(self.steps)}
        if self.config:
            out["config"] = dict(self.config)
        return out


class PlannerRunner:
    """Layer [A] Python Plan-and-Execute Engine with HITL approval and failure replanning."""

    @staticmethod
    def _sanitize_steps(raw_steps: List[Any], max_steps: int, ctx: Dict[str, Any]) -> List[Dict[str, Any]]:
        if not isinstance(raw_steps, list) or len(raw_steps) == 0:
            raise ValueError("[Liate Plan Error]: Planner returned an empty plan (0 steps).")
        tools_set = set((ctx.get("tools") or {}).keys())
        subagents_set = set(ctx.get("subAgentNames") or [])
        sanitized: List[Dict[str, Any]] = []
        for idx, item in enumerate(raw_steps[:max_steps]):
            if not isinstance(item, dict):
                raise ValueError(f"[Liate Plan Error]: Invalid non-dict step at index {idx}.")
            sid = str(item.get("id") or f"plan_step_{idx + 1}").strip()
            rtype = str(item.get("type") or "agent").strip().lower()
            if rtype == "tool":
                if item.get("tool") not in tools_set:
                    raise ValueError(
                        f"[Liate Plan Error]: Planned tool '{item.get('tool')}' at step '{sid}' is not registered in Layer [T]."
                    )
                sanitized.append({
                    "id": sid,
                    "type": "tool",
                    "tool": item["tool"],
                    "args": item.get("args") if isinstance(item.get("args"), dict) else {},
                })
            elif rtype == "subagent":
                if item.get("subAgent") not in subagents_set:
                    raise ValueError(
                        f"[Liate Plan Error]: Planned subAgent '{item.get('subAgent')}' at step '{sid}' is not registered in Layer [A]."
                    )
                prompt = item.get("prompt")
                if not isinstance(prompt, str) or not prompt.strip():
                    raise ValueError(f"[Liate Plan Error]: Planned subAgent step '{sid}' is missing a valid prompt.")
                sanitized.append({
                    "id": sid,
                    "type": "subagent",
                    "subAgent": item["subAgent"],
                    "prompt": prompt,
                })
            elif rtype == "sleep":
                ms = min(max(0, int(item.get("sleepMs") or 0)), 60000)
                sanitized.append({"id": sid, "type": "sleep", "sleepMs": ms})
            elif rtype == "agent":
                prompt = item.get("prompt")
                if not isinstance(prompt, str) or not prompt.strip():
                    raise ValueError(f"[Liate Plan Error]: Planned agent step '{sid}' is missing a valid prompt.")
                sanitized.append({"id": sid, "type": "agent", "prompt": prompt})
            else:
                raise ValueError(f"[Liate Plan Error]: Unsupported planned step type '{rtype}' at step '{sid}'.")
        return sanitized

    @staticmethod
    def execute_plan(
        plan_input: Union[Plan, Dict[str, Any]],
        ctx: Dict[str, Any],
        options: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        opts = options or {}
        if isinstance(plan_input, Plan):
            plan_obj = plan_input
        else:
            plan_obj = Plan(
                goal=str(plan_input.get("goal") or ""),
                steps=plan_input.get("steps") or [],
                config=plan_input.get("config"),
            )
        config = dict(plan_obj.config or Plan.auto())

        if config.get("requireApproval") and not opts.get("planApproved"):
            store: CheckpointStore = opts.get("checkpointStore") or default_checkpoint_store
            cid = store.create_id()
            pending_call = {
                "id": cid,
                "name": PLAN_APPROVAL_TOOL,
                "arguments": {"goal": plan_obj.goal, "steps": plan_obj.to_dict()["steps"]},
            }
            store.save({
                "checkpointId": cid,
                "agentName": ctx.get("agentName", "agent"),
                "step": 0,
                "maxSteps": len(plan_obj.steps),
                "model": opts.get("model", ctx.get("model", "plan")),
                "systemInstruction": PLAN_CHECKPOINT_MARKER,
                "messages": [{"role": "user", "content": plan_obj.goal}],
                "steps": [],
                "pendingToolCalls": [pending_call],
                "status": "paused",
                "createdAt": _utc_now(),
                "updatedAt": _utc_now(),
            })
            return {
                "text": f"Plan approval required before executing {len(plan_obj.steps)} step(s).",
                "steps": [],
                "totalSteps": 0,
                "model": opts.get("model", ctx.get("model", "plan")),
                "durationMs": 0.0,
                "finishReason": "paused_for_approval",
                "checkpointId": cid,
                "pendingApproval": {"checkpointId": cid, "step": 0, "toolCalls": [pending_call]},
                "stepOutputs": {},
                "plan": plan_obj.to_dict(),
                "replansUsed": 0,
            }

        current_steps: Any = plan_obj.to_runtime_dict()["steps"]
        goal = plan_obj.goal
        replans_used = 0
        max_replans = max(0, int(config.get("maxReplans") or 1)) if config.get("replanOnFailure", True) else 0
        completed: Dict[str, Dict[str, Any]] = {}

        while True:
            try:
                res = WorkflowRunner.execute(
                    current_steps,
                    goal,
                    ctx,
                    opts,
                    on_step_output=lambda sid, out: completed.__setitem__(sid, out),
                )
                res["plan"] = plan_obj.to_dict()
                res["replansUsed"] = replans_used
                return res
            except Exception as err:
                if replans_used >= max_replans or "generate_plan" not in ctx:
                    raise
                replans_used += 1
                next_plan = ctx["generate_plan"](goal, {"failedError": str(err), "completedSteps": dict(completed)})
                plan_obj = next_plan if isinstance(next_plan, Plan) else Plan(goal, next_plan.get("steps", []), config)
                current_steps = plan_obj.to_runtime_dict()["steps"]
