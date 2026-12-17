"""
LIATE Layer [A] Python Multi-Agent Orchestrator (`multi_agent.py`)

First-class OOP multi-agent collaboration engine supporting 5 coordination topologies:
  1. `supervisor` — central coordinator delegates dynamically via tool calls
  2. `handoff`    — direct peer-to-peer control transfer across specialists
  3. `swarm`      — shared-blackboard discussion (round-robin or moderator-driven)
  4. `broadcast`  — concurrent fan-out across specialists + optional synthesizer merge
  5. `pipeline`   — deterministic sequential chain across heterogeneous agents
"""
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Dict, List, Optional
import inspect
import json
import re
import time
import urllib.error
import urllib.request
import uuid

from .template import _utc_now
from ..version import get_user_agent


_HTTP_URL_RE = re.compile(r"^https?://", re.IGNORECASE)


def _is_http_url(val: Any) -> bool:
    return isinstance(val, str) and bool(_HTTP_URL_RE.match(val.strip()))


def _safe_tool_key(name: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_]", "_", name)


def _resolve_member_target(raw: Any, fallback_name: str) -> Dict[str, Any]:
    if isinstance(raw, str):
        trimmed = raw.strip()
        if _is_http_url(trimmed):
            return {"kind": "a2a", "target": trimmed}
        raise ValueError(
            f"[Liate MultiAgent Error]: String target for member '{fallback_name}' must be a valid http(s) A2A URL (received '{raw}')."
        )
    if isinstance(raw, type):
        if callable(getattr(raw, "run", None)):
            return {"kind": "instance", "target": raw()}
        raise ValueError(
            f"[Liate MultiAgent Error]: Class target for member '{fallback_name}' must implement '.run(prompt, options)'."
        )
    if callable(raw) and not callable(getattr(raw, "run", None)):
        return {"kind": "fn", "target": raw}
    if raw is not None and callable(getattr(raw, "run", None)):
        return {"kind": "instance", "target": raw}
    if isinstance(raw, dict):
        if isinstance(raw.get("a2aUrl"), str) and raw.get("a2aUrl").strip():
            return {"kind": "a2a", "target": raw["a2aUrl"].strip()}
        return {"kind": "spec", "target": raw}
    raise ValueError(f"[Liate MultiAgent Error]: Invalid member target for '{fallback_name}'.")


def _serialize_target(raw: Any) -> Any:
    if isinstance(raw, str):
        return raw
    if isinstance(raw, type):
        if callable(getattr(raw, "run", None)):
            return {"type": "class", "name": getattr(raw, "__name__", "AgentClass")}
        return {"type": "fn", "name": getattr(raw, "__name__", "fn")}
    if callable(raw) and not callable(getattr(raw, "run", None)):
        return {"type": "fn", "name": getattr(raw, "__name__", "fn")}
    if hasattr(raw, "to_module") and callable(raw.to_module):
        return raw.to_module()
    if hasattr(raw, "to_dict") and callable(raw.to_dict):
        return raw.to_dict()
    if raw is not None and callable(getattr(raw, "run", None)):
        return {"type": "agent_instance", "name": getattr(raw, "name", None) or type(raw).__name__}
    if isinstance(raw, dict):
        return dict(raw)
    return raw


def _format_blackboard_context(
    blackboard: Dict[str, Any],
    extra: Optional[Dict[str, Any]] = None,
) -> str:
    sections: List[str] = []
    state = blackboard.get("state") or {}
    messages = blackboard.get("messages") or []
    if len(state) > 0:
        sections.append(f"[Shared Blackboard State]:\n{json.dumps(state, indent=2)}")
    if len(messages) > 0:
        recent_lines = []
        for m in messages[-8:]:
            arrow = f" -> {m['to']}" if m.get("to") else ""
            recent_lines.append(f"- {m['from']}{arrow} (round {m['round']}): {m['content']}")
        sections.append("[Recent Team Transcript]:\n" + "\n".join(recent_lines))
    if extra:
        for k, v in extra.items():
            if v is not None and len(str(v)) > 0:
                formatted = v if isinstance(v, str) else json.dumps(v)
                sections.append(f"[{k}]: {formatted}")
    return "\n\n".join(sections)


def validate_multi_agent_spec(spec: Dict[str, Any]) -> None:
    agents = spec.get("agents") or {}
    if not isinstance(agents, dict) or len(agents) == 0:
        raise ValueError(
            "[Liate MultiAgent Error]: MultiAgent team must define at least one member in 'agents'."
        )
    key_set = set(agents.keys())
    entry = spec.get("entry")
    if entry and entry not in key_set:
        raise ValueError(
            f"[Liate MultiAgent Error]: Entry agent '{entry}' does not exist in 'agents'."
        )
    order = spec.get("order")
    if isinstance(order, list):
        for k in order:
            if k not in key_set:
                raise ValueError(
                    f"[Liate MultiAgent Error]: Member '{k}' in 'order' does not exist in 'agents'."
                )
    mode = spec.get("mode")
    supervisor = spec.get("supervisor")
    if mode == "supervisor" and isinstance(supervisor, str) and not _is_http_url(supervisor) and supervisor not in key_set:
        raise ValueError(
            f"[Liate MultiAgent Error]: Supervisor key '{supervisor}' does not exist in 'agents'."
        )
    synthesizer = spec.get("synthesizer")
    if isinstance(synthesizer, str) and not _is_http_url(synthesizer) and synthesizer not in key_set:
        raise ValueError(
            f"[Liate MultiAgent Error]: Synthesizer key '{synthesizer}' does not exist in 'agents'."
        )
    moderator = spec.get("moderator")
    if isinstance(moderator, str) and not _is_http_url(moderator) and moderator not in key_set:
        raise ValueError(
            f"[Liate MultiAgent Error]: Moderator key '{moderator}' does not exist in 'agents'."
        )


def _send_a2a_message(base_url: str, prompt: str, session_id: str) -> Dict[str, Any]:
    url = base_url.rstrip("/")
    payload = {
        "jsonrpc": "2.0",
        "id": f"req_{uuid.uuid4().hex[:12]}",
        "method": "message/send",
        "params": {
            "message": {
                "messageId": f"msg_{uuid.uuid4().hex[:12]}",
                "role": "user",
                "kind": "message",
                "parts": [{"kind": "text", "text": prompt}],
            },
            "configuration": {"sessionId": session_id},
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "User-Agent": get_user_agent("multi-agent-a2a"),
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            parsed = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        body = err.read().decode("utf-8")
        raise RuntimeError(f"[Liate MultiAgent A2A Error] HTTP {err.code}: {body}") from err

    if isinstance(parsed, dict) and parsed.get("error"):
        raise RuntimeError(f"[Liate MultiAgent A2A Error]: {parsed['error']}")

    result = parsed.get("result", parsed) if isinstance(parsed, dict) else {}
    parts = (
        ((result.get("status") or {}).get("message") or {}).get("parts")
        or []
    )
    texts = [p.get("text", "") for p in parts if isinstance(p, dict) and p.get("kind") == "text"]
    if not texts and isinstance(result.get("artifacts"), list) and result["artifacts"]:
        art_parts = result["artifacts"][0].get("parts") or []
        texts = [p.get("text", "") for p in art_parts if isinstance(p, dict) and p.get("kind") == "text"]
    return {
        "text": "\n".join(t for t in texts if t),
        "artifacts": result.get("artifacts"),
    }


def _call_fn_target(fn: Callable[..., Any], prompt: str, call_ctx: Dict[str, Any]) -> Any:
    try:
        sig = inspect.signature(fn)
        params = list(sig.parameters.values())
        has_varargs = any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in params)
        positional_count = sum(
            1
            for p in params
            if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
        )
        if has_varargs or positional_count >= 2:
            return fn(prompt, call_ctx)
        if positional_count == 1:
            return fn(prompt)
        return fn()
    except (ValueError, TypeError):
        return fn(prompt, call_ctx)


def _instantiate_spec_agent(spec: Dict[str, Any], member_key: str) -> Any:
    from ..om import liate

    attrs: Dict[str, Any] = {}
    if any(k in spec for k in ("L", "l", "llm", "A", "a", "agent")):
        for key in (
            "L", "l", "llm",
            "I", "i", "integration",
            "A", "a", "agent",
            "T", "t", "tools",
            "E", "e", "environment",
            "name",
        ):
            if key in spec:
                attrs[key] = spec[key]
    else:
        attrs["A"] = dict(spec)
        if "name" not in attrs["A"]:
            attrs["A"]["name"] = member_key
    cls = type(f"DynamicMember_{_safe_tool_key(member_key)}", (liate,), attrs)
    return cls()


def _invoke_member(
    member_key: str,
    raw_target: Any,
    prompt: str,
    call_ctx: Dict[str, Any],
    extra_tools: Optional[List[Dict[str, Any]]] = None,
    options: Optional[Dict[str, Any]] = None,
    bypass_member_orchestration: bool = False,
) -> Dict[str, Any]:
    started = time.perf_counter()
    resolved = _resolve_member_target(raw_target, member_key)
    tools_list = list(extra_tools or [])
    if tools_list:
        call_ctx = {
            **call_ctx,
            "tools": {t["name"]: t["execute"] for t in tools_list if "name" in t and callable(t.get("execute"))},
        }

    if resolved["kind"] == "fn":
        out = _call_fn_target(resolved["target"], prompt, call_ctx)
        duration_ms = (time.perf_counter() - started) * 1000.0
        if out is None:
            return {"text": "", "model": "fn", "durationMs": duration_ms}
        if isinstance(out, str):
            return {"text": out, "model": "fn", "durationMs": duration_ms}
        if isinstance(out, dict):
            text = out["text"] if isinstance(out.get("text"), str) else json.dumps(out)
            state_patch = out.get("state") if isinstance(out.get("state"), dict) else (
                out.get("statePatch") if isinstance(out.get("statePatch"), dict) else None
            )
            return {
                "text": text,
                "data": out["data"] if "data" in out else out,
                "model": out["model"] if isinstance(out.get("model"), str) else "fn",
                "durationMs": duration_ms,
                "handoffTo": out.get("handoffTo") or out.get("handoff_to"),
                "handoffReason": out.get("reason") or out.get("handoffReason") or out.get("handoff_reason"),
                "statePatch": state_patch,
            }
        return {"text": str(out), "model": "fn", "durationMs": duration_ms}

    if resolved["kind"] == "a2a":
        run_id = (options or {}).get("runId")
        session_id = f"team_{run_id}_{member_key}" if run_id else f"team_{member_key}"
        a2a_res = _send_a2a_message(resolved["target"], prompt, session_id)
        return {
            "text": a2a_res["text"],
            "data": a2a_res.get("artifacts"),
            "model": f"a2a:{resolved['target']}",
            "durationMs": (time.perf_counter() - started) * 1000.0,
        }

    created_temp = False
    runner_obj = resolved["target"]
    if resolved["kind"] == "spec":
        runner_obj = _instantiate_spec_agent(resolved["target"], member_key)
        created_temp = True

    try:
        context_payload = {
            "teamMode": call_ctx["mode"],
            "memberKey": member_key,
            "round": call_ctx["round"],
            "blackboard": call_ctx["blackboard"]["state"],
        }
        safe_opts = {
            k: v
            for k, v in (options or {}).items()
            if k not in ("coordinatorAgent", "coordinator_agent", "blackboard")
        }
        merged_tools = [*(safe_opts.get("tools") or []), *tools_list]
        child_opts: Dict[str, Any] = {
            **safe_opts,
            "context": context_payload,
            "bypassDAG": bypass_member_orchestration,
            "bypassGraph": bypass_member_orchestration,
            "bypassWorkflow": bypass_member_orchestration,
            "bypassPlan": bypass_member_orchestration,
            "bypassTeam": True,
        }
        if merged_tools:
            child_opts["tools"] = merged_tools

        raw_res = runner_obj.run(prompt, child_opts)
    finally:
        if created_temp and hasattr(runner_obj, "close") and callable(runner_obj.close):
            runner_obj.close()

    duration_ms = (time.perf_counter() - started) * 1000.0
    if isinstance(raw_res, str):
        return {"text": raw_res, "data": None, "model": "agent", "durationMs": duration_ms}
    if isinstance(raw_res, dict):
        res_data = raw_res.get("data")
        res_text = raw_res.get("text") if isinstance(raw_res.get("text"), str) else str(raw_res.get("response", ""))
        res_model = str(raw_res.get("model") or getattr(runner_obj, "L", None) or getattr(runner_obj, "llm", None) or "agent")
    else:
        res_data = getattr(raw_res, "data", None)
        res_text = getattr(raw_res, "text", None) or getattr(raw_res, "response", "") or ""
        raw_dict = getattr(raw_res, "raw", {}) or {}
        res_model = str(
            raw_dict.get("model")
            or getattr(runner_obj, "L", None)
            or getattr(runner_obj, "llm", None)
            or "agent"
        )

    state_patch = (
        res_data.get("state")
        if isinstance(res_data, dict) and isinstance(res_data.get("state"), dict)
        else None
    )
    return {
        "text": str(res_text),
        "data": res_data,
        "model": res_model,
        "durationMs": duration_ms,
        "handoffTo": res_data.get("handoffTo") or res_data.get("handoff_to") if isinstance(res_data, dict) else None,
        "handoffReason": res_data.get("reason") or res_data.get("handoffReason") if isinstance(res_data, dict) else None,
        "statePatch": state_patch,
    }


def _resolve_executable_target(raw: Any, member_key: str, agents_map: Dict[str, Any]) -> Any:
    if isinstance(raw, str) and raw in agents_map:
        return agents_map[raw]
    return raw


class MultiAgent:
    """
    First-class OOP Multi-Agent Orchestrator supporting 5 coordination topologies:
      - supervisor
      - handoff
      - swarm
      - broadcast
      - pipeline
    """

    def __init__(
        self,
        name: str = "multi-agent-team",
        mode: str = "supervisor",
        agents: Optional[Dict[str, Any]] = None,
        supervisor: Any = None,
        moderator: Any = None,
        synthesizer: Any = None,
        entry: Optional[str] = None,
        order: Optional[List[str]] = None,
        strategy: str = "round-robin",
        max_turns: Optional[int] = None,
        max_handoffs: Optional[int] = None,
        max_rounds: Optional[int] = None,
        max_concurrency: Optional[int] = None,
        blackboard: Optional[Dict[str, Any]] = None,
        roles: Optional[Dict[str, Dict[str, Any]]] = None,
        *,
        maxTurns: Optional[int] = None,
        maxHandoffs: Optional[int] = None,
        maxRounds: Optional[int] = None,
        maxConcurrency: Optional[int] = None,
    ):
        self.name = name or "multi-agent-team"
        self.mode = mode or "supervisor"
        self.agents: Dict[str, Any] = dict(agents or {})
        self.supervisor_target = supervisor
        self.moderator_target = moderator
        self.synthesizer_target = synthesizer
        self.entry = entry
        self.order: List[str] = list(order) if order is not None else list(self.agents.keys())
        self.strategy = strategy or "round-robin"
        raw_turns = max_turns if max_turns is not None else (maxTurns if maxTurns is not None else 10)
        raw_handoffs = max_handoffs if max_handoffs is not None else (maxHandoffs if maxHandoffs is not None else 8)
        raw_rounds = max_rounds if max_rounds is not None else (maxRounds if maxRounds is not None else 2)
        self.max_turns = max(1, int(raw_turns))
        self.max_handoffs = max(1, int(raw_handoffs))
        self.max_rounds = max(1, int(raw_rounds))
        self.max_concurrency = max_concurrency if max_concurrency is not None else maxConcurrency
        self.initial_blackboard: Dict[str, Any] = dict(blackboard or {})
        self.roles: Dict[str, Dict[str, Any]] = dict(roles or {})

    @classmethod
    def supervisor(cls, **kwargs: Any) -> "MultiAgent":
        kwargs["mode"] = "supervisor"
        return cls(**kwargs)

    @classmethod
    def handoff(cls, **kwargs: Any) -> "MultiAgent":
        kwargs["mode"] = "handoff"
        return cls(**kwargs)

    @classmethod
    def swarm(cls, **kwargs: Any) -> "MultiAgent":
        kwargs["mode"] = "swarm"
        return cls(**kwargs)

    @classmethod
    def broadcast(cls, **kwargs: Any) -> "MultiAgent":
        kwargs["mode"] = "broadcast"
        return cls(**kwargs)

    @classmethod
    def pipeline(cls, order: List[str], agents: Dict[str, Any], **kwargs: Any) -> "MultiAgent":
        kwargs["mode"] = "pipeline"
        kwargs["order"] = order
        kwargs["agents"] = agents
        return cls(**kwargs)

    def add_agent(self, name: str, target: Any, meta: Optional[Dict[str, Any]] = None) -> "MultiAgent":
        self.agents[name] = target
        if name not in self.order:
            self.order.append(name)
        if meta is not None:
            self.roles[name] = meta
        return self

    def set_entry(self, name: str) -> "MultiAgent":
        self.entry = name
        return self

    def set_supervisor(self, target: Any) -> "MultiAgent":
        self.supervisor_target = target
        return self

    def set_moderator(self, target: Any) -> "MultiAgent":
        self.moderator_target = target
        return self

    def set_synthesizer(self, target: Any) -> "MultiAgent":
        self.synthesizer_target = target
        return self

    def set_blackboard(self, initial_state: Dict[str, Any]) -> "MultiAgent":
        self.initial_blackboard = dict(initial_state)
        return self

    def validate(self) -> None:
        validate_multi_agent_spec(self.to_dict())

    def to_runtime_dict(self) -> Dict[str, Any]:
        spec: Dict[str, Any] = {
            "name": self.name,
            "mode": self.mode,
            "agents": {k: _serialize_target(v) for k, v in self.agents.items()},
            "_rawAgents": dict(self.agents),
            "strategy": self.strategy,
            "maxTurns": self.max_turns,
            "maxHandoffs": self.max_handoffs,
            "maxRounds": self.max_rounds,
        }
        if self.supervisor_target is not None:
            spec["supervisor"] = (
                self.supervisor_target
                if isinstance(self.supervisor_target, str)
                else _serialize_target(self.supervisor_target)
            )
            spec["_rawSupervisor"] = self.supervisor_target
        if self.moderator_target is not None:
            spec["moderator"] = (
                self.moderator_target
                if isinstance(self.moderator_target, str)
                else _serialize_target(self.moderator_target)
            )
            spec["_rawModerator"] = self.moderator_target
        if self.synthesizer_target is not None:
            spec["synthesizer"] = (
                self.synthesizer_target
                if isinstance(self.synthesizer_target, str)
                else _serialize_target(self.synthesizer_target)
            )
            spec["_rawSynthesizer"] = self.synthesizer_target
        if self.entry:
            spec["entry"] = self.entry
        if self.order:
            spec["order"] = list(self.order)
        if self.max_concurrency is not None:
            spec["maxConcurrency"] = self.max_concurrency
        if self.initial_blackboard:
            spec["blackboard"] = dict(self.initial_blackboard)
        if self.roles:
            spec["roles"] = dict(self.roles)
        return spec

    def to_dict(self) -> Dict[str, Any]:
        rt = self.to_runtime_dict()
        for hidden in ("_rawAgents", "_rawSupervisor", "_rawModerator", "_rawSynthesizer"):
            rt.pop(hidden, None)
        return rt

    toJSON = to_dict

    def run(self, prompt: str, options: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        return MultiAgentRunner.execute(self, prompt, options)


Team = MultiAgent


class MultiAgentRunner:
    """Runtime execution engine for MultiAgent topologies."""

    @staticmethod
    def execute(
        input_spec: Any,
        prompt: str,
        options: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        started = time.perf_counter()
        spec = input_spec.to_runtime_dict() if isinstance(input_spec, MultiAgent) else dict(input_spec)
        validate_multi_agent_spec(spec)

        raw_agents: Dict[str, Any] = dict(spec.get("_rawAgents") or spec.get("agents") or {})
        order = spec.get("order")
        member_keys: List[str] = list(order) if isinstance(order, list) and len(order) > 0 else list(raw_agents.keys())
        mode = spec.get("mode", "supervisor")
        max_turns = max(1, int(spec.get("maxTurns") or 10))
        max_handoffs = max(1, int(spec.get("maxHandoffs") or 8))
        max_rounds = max(1, int(spec.get("maxRounds") or 2))
        opts = options or {}
        logger = opts.get("logger")
        run_id = opts.get("runId")
        team_name = spec.get("name") or "multi-agent-team"

        blackboard: Dict[str, Any] = {
            "state": {**(spec.get("blackboard") or {}), **(opts.get("blackboard") or {})},
            "messages": [],
        }
        turns: List[Dict[str, Any]] = []
        agent_steps: List[Dict[str, Any]] = []
        handoff_chain: List[str] = []
        agent_outputs: Dict[str, Dict[str, Any]] = {}

        def _record_turn(
            agent_key: str,
            role: str,
            turn_input: str,
            output: Dict[str, Any],
            round_num: int,
            handoff_to: Optional[str] = None,
        ) -> None:
            msg: Dict[str, Any] = {
                "from": agent_key,
                "round": round_num,
                "content": output["text"],
                "timestamp": _utc_now(),
            }
            if handoff_to:
                msg["to"] = handoff_to
                msg["handoffTo"] = handoff_to
            blackboard["messages"].append(msg)

            agent_outputs[agent_key] = {
                "text": output["text"],
                "data": output.get("data"),
                "model": output["model"],
                "durationMs": output["durationMs"],
            }
            turn_entry: Dict[str, Any] = {
                "agent": agent_key,
                "role": role,
                "input": turn_input,
                "output": output["text"],
                "data": output.get("data"),
                "model": output["model"],
                "durationMs": output["durationMs"],
                "round": round_num,
            }
            if handoff_to:
                turn_entry["handoffTo"] = handoff_to
            turns.append(turn_entry)

            agent_steps.append({
                "step": len(agent_steps) + 1,
                "thought": f"[{mode}] {agent_key} ({role})" + (f" -> handoff:{handoff_to}" if handoff_to else ""),
                "output": output["text"],
                "timestamp": int(time.time() * 1000),
            })

            if logger:
                log_data: Dict[str, Any] = {
                    "mode": mode,
                    "agent": agent_key,
                    "role": role,
                    "round": round_num,
                }
                if handoff_to:
                    log_data["handoffTo"] = handoff_to
                logger.info(
                    team_name,
                    "team.handoff" if handoff_to else "team.turn",
                    log_data,
                    run_id=run_id,
                    duration_ms=output["durationMs"],
                )

        def _build_call_ctx(member_key: str, round_num: int) -> Dict[str, Any]:
            return {
                "memberKey": member_key,
                "mode": mode,
                "goal": prompt,
                "round": round_num,
                "blackboard": {"state": blackboard["state"], "messages": list(blackboard["messages"])},
                "outputs": dict(agent_outputs),
                "options": options,
            }

        def _finalize(final_text: str, final_data: Any, model: str) -> Dict[str, Any]:
            duration_ms = (time.perf_counter() - started) * 1000.0
            if logger:
                logger.info(
                    team_name,
                    "team.end",
                    {
                        "mode": mode,
                        "totalTurns": len(turns),
                        "handoffChain": handoff_chain,
                        "finishReason": "stop",
                    },
                    run_id=run_id,
                    duration_ms=duration_ms,
                )
            return {
                "text": final_text,
                "data": final_data,
                "steps": agent_steps,
                "totalSteps": len(agent_steps),
                "model": model,
                "durationMs": duration_ms,
                "finishReason": "stop",
                "mode": mode,
                "turns": turns,
                "handoffChain": handoff_chain,
                "blackboard": blackboard,
                "agentOutputs": agent_outputs,
            }

        if logger:
            logger.info(
                team_name,
                "team.start",
                {
                    "mode": mode,
                    "members": member_keys,
                    "entry": spec.get("entry"),
                },
                run_id=run_id,
            )

        roles_map = spec.get("roles") or {}

        try:
            # 1. PIPELINE MODE
            if mode == "pipeline":
                prev_text = prompt
                last_model = "pipeline"
                last_data: Any = None
                for idx, key in enumerate(member_keys):
                    meta = roles_map.get(key) or {}
                    member_prompt = (
                        prompt
                        if idx == 0
                        else f"{prompt}\n\n{_format_blackboard_context(blackboard, {'Previous Agent Output': prev_text})}"
                    )
                    out = _invoke_member(key, raw_agents[key], member_prompt, _build_call_ctx(key, idx + 1), [], options)
                    if out.get("statePatch"):
                        blackboard["state"].update(out["statePatch"])
                    _record_turn(key, meta.get("role") or "pipeline-stage", member_prompt, out, idx + 1)
                    prev_text = out["text"]
                    last_model = out["model"]
                    last_data = out.get("data")
                return _finalize(prev_text, last_data if last_data is not None else blackboard["state"], last_model)

            # 2. BROADCAST MODE
            if mode == "broadcast":
                max_conc = spec.get("maxConcurrency")
                chunk_size = int(max_conc) if isinstance(max_conc, int) and max_conc > 0 else len(member_keys)
                for offset in range(0, len(member_keys), chunk_size):
                    batch = member_keys[offset : offset + chunk_size]
                    batch_prompt = (
                        f"{prompt}\n\n{_format_blackboard_context(blackboard)}"
                        if len(blackboard["state"]) > 0
                        else prompt
                    )
                    with ThreadPoolExecutor(max_workers=max(1, len(batch))) as pool:
                        futures = [
                            (key, pool.submit(_invoke_member, key, raw_agents[key], batch_prompt, _build_call_ctx(key, 1), [], options))
                            for key in batch
                        ]
                        results = [(key, fut.result()) for key, fut in futures]
                    for key, out in results:
                        if out.get("statePatch"):
                            blackboard["state"].update(out["statePatch"])
                        _record_turn(key, (roles_map.get(key) or {}).get("role") or "specialist", batch_prompt, out, 1)

                outputs_summary = {k: v["text"] for k, v in agent_outputs.items()}
                raw_synth = spec.get("_rawSynthesizer") if "_rawSynthesizer" in spec else spec.get("synthesizer")
                if raw_synth is not None:
                    synth_target = _resolve_executable_target(raw_synth, "synthesizer", raw_agents)
                    synth_key = spec.get("synthesizer") if isinstance(spec.get("synthesizer"), str) and spec.get("synthesizer") in raw_agents else "synthesizer"
                    synth_prompt = (
                        "Synthesize the specialist team responses into one final answer for the user goal.\n\n"
                        f"Goal: {prompt}\n\n"
                        f"Specialist Outputs:\n{json.dumps(outputs_summary, indent=2)}"
                        + (
                            f"\n\nBlackboard State:\n{json.dumps(blackboard['state'], indent=2)}"
                            if len(blackboard["state"]) > 0
                            else ""
                        )
                    )
                    synth_out = _invoke_member(synth_key, synth_target, synth_prompt, _build_call_ctx("synthesizer", 2), [], options)
                    if synth_out.get("statePatch"):
                        blackboard["state"].update(synth_out["statePatch"])
                    _record_turn("synthesizer", "synthesizer", synth_prompt, synth_out, 2)
                    return _finalize(
                        synth_out["text"],
                        {"outputs": outputs_summary, "blackboard": blackboard["state"]},
                        synth_out["model"],
                    )

                return _finalize(json.dumps(outputs_summary), outputs_summary, f"broadcast:{len(member_keys)}")

            # 3. HANDOFF MODE
            if mode == "handoff":
                current_key = spec.get("entry") or member_keys[0]
                hop = 0
                current_task = prompt

                while True:
                    handoff_chain.append(current_key)
                    pending_handoff: Dict[str, Any] = {}

                    peer_tools: List[Dict[str, Any]] = []
                    for peer_key in member_keys:
                        if peer_key == current_key:
                            continue
                        peer_meta = roles_map.get(peer_key) or {}
                        peer_role = peer_meta.get("intent") or peer_meta.get("role") or f"Specialist '{peer_key}'"

                        def _make_handoff_exec(target_k: str) -> Callable[[Dict[str, Any]], str]:
                            def _exec(args: Dict[str, Any]) -> str:
                                if pending_handoff:
                                    return f"Already handing off to '{pending_handoff['target']}'. Finish turn cleanly."
                                patch = args.get("statePatch") or args.get("state_patch")
                                if isinstance(patch, dict):
                                    blackboard["state"].update(patch)
                                pending_handoff["target"] = target_k
                                pending_handoff["reason"] = str(args.get("reason") or "specialist handoff")
                                if isinstance(args.get("context"), str):
                                    pending_handoff["context"] = args["context"]
                                return f"Handoff accepted -> '{target_k}'. Stop calling tools and summarize handoff."
                            return _exec

                        peer_tools.append({
                            "name": f"handoff_to_{_safe_tool_key(peer_key)}",
                            "description": f"Transfer active control and context to specialist agent '{peer_key}' ({peer_role}).",
                            "parameters": {
                                "type": "object",
                                "properties": {
                                    "reason": {"type": "string", "description": "Why this specialist should take over."},
                                    "context": {"type": "string", "description": "Focused task context for the target specialist."},
                                    "statePatch": {"type": "object", "description": "Optional key/value updates for shared blackboard state."},
                                },
                                "required": ["reason"],
                            },
                            "execute": _make_handoff_exec(peer_key),
                        })

                    effective_prompt = (
                        current_task
                        if hop == 0
                        else f"{prompt}\n\n{_format_blackboard_context(blackboard, {'Handoff Task': current_task})}"
                    )
                    out = _invoke_member(
                        current_key,
                        raw_agents[current_key],
                        effective_prompt,
                        _build_call_ctx(current_key, hop + 1),
                        peer_tools,
                        options,
                    )
                    if out.get("statePatch"):
                        blackboard["state"].update(out["statePatch"])

                    handoff_target = pending_handoff.get("target") or out.get("handoffTo")
                    handoff_reason = pending_handoff.get("reason") or out.get("handoffReason")
                    handoff_context = pending_handoff.get("context")

                    if handoff_target and handoff_target not in raw_agents:
                        raise RuntimeError(
                            f"[Liate MultiAgent Error]: Agent '{current_key}' attempted handoff to unknown agent '{handoff_target}'. Available: {', '.join(member_keys)}."
                        )

                    _record_turn(
                        current_key,
                        (roles_map.get(current_key) or {}).get("role") or "specialist",
                        effective_prompt,
                        out,
                        hop + 1,
                        handoff_target,
                    )

                    if not handoff_target:
                        final_data = out.get("data") if out.get("data") is not None else blackboard["state"]
                        return _finalize(out["text"], final_data, out["model"])

                    hop += 1
                    if hop > max_handoffs:
                        chain_str = " -> ".join([*handoff_chain, handoff_target])
                        raise RuntimeError(
                            f"[Liate MultiAgent Error]: Multi-agent handoff exceeded maxHandoffs ({max_handoffs}). Chain: {chain_str}."
                        )

                    current_task = handoff_context or handoff_reason or out["text"] or prompt
                    current_key = handoff_target

            # 4. SWARM MODE
            if mode == "swarm":
                last_out: Dict[str, Any] = {"text": "", "data": None, "model": "swarm"}
                raw_mod = spec.get("_rawModerator") if "_rawModerator" in spec else spec.get("moderator")
                if spec.get("strategy") == "moderator" and raw_mod is not None:
                    mod_target = _resolve_executable_target(raw_mod, "moderator", raw_agents)
                    mod_key_ref = spec.get("moderator") if isinstance(spec.get("moderator"), str) else None
                    speaker_pool = [k for k in member_keys if k != mod_key_ref]
                    for turn_num in range(1, max_turns + 1):
                        mod_prompt = (
                            f"You are coordinating a multi-agent swarm. Select the next specialist from [{', '.join(speaker_pool)}] "
                            "or set done=true with a finalAnswer.\n"
                            'Respond strictly in JSON: {"next":"<key>","instruction":"<task>","done":false,"finalAnswer":""}.\n\n'
                            f"Goal: {prompt}\n\n{_format_blackboard_context(blackboard)}"
                        )
                        mod_out = _invoke_member("moderator", mod_target, mod_prompt, _build_call_ctx("moderator", turn_num), [], options)
                        decision = mod_out.get("data")
                        if not isinstance(decision, dict) or ("next" not in decision and "done" not in decision):
                            cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", mod_out["text"].strip(), flags=re.IGNORECASE)
                            try:
                                decision = json.loads(cleaned)
                            except Exception as parse_err:
                                raise RuntimeError(
                                    f"[Liate MultiAgent Error]: Swarm moderator returned invalid JSON decision: {mod_out['text'][:150]}"
                                ) from parse_err

                        if decision.get("done"):
                            answer = str(decision.get("finalAnswer") or last_out["text"] or mod_out["text"])
                            _record_turn("moderator", "moderator", mod_prompt, {**mod_out, "text": answer}, turn_num)
                            return _finalize(answer, blackboard["state"], mod_out["model"])

                        chosen = str(decision.get("next") or "")
                        if not chosen or chosen not in raw_agents:
                            raise RuntimeError(
                                f"[Liate MultiAgent Error]: Swarm moderator selected unknown agent '{chosen}'. Available: {', '.join(speaker_pool)}."
                            )
                        task = str(decision.get("instruction") or prompt)
                        _record_turn("moderator", "moderator", mod_prompt, mod_out, turn_num, chosen)
                        handoff_chain.append(chosen)

                        member_out = _invoke_member(
                            chosen,
                            raw_agents[chosen],
                            f"{task}\n\n{_format_blackboard_context(blackboard)}",
                            _build_call_ctx(chosen, turn_num),
                            [],
                            options,
                        )
                        if member_out.get("statePatch"):
                            blackboard["state"].update(member_out["statePatch"])
                        _record_turn(chosen, (roles_map.get(chosen) or {}).get("role") or "swarm-member", task, member_out, turn_num)
                        last_out = member_out
                    raise RuntimeError(f"[Liate MultiAgent Error]: Swarm moderator exceeded maxTurns ({max_turns}) without reaching done.")

                turn_count = 0
                consensus_reached = False
                for round_num in range(1, max_rounds + 1):
                    if consensus_reached:
                        break
                    for key in member_keys:
                        turn_count += 1
                        if turn_count > max_turns:
                            raise RuntimeError(f"[Liate MultiAgent Error]: Swarm exceeded maxTurns ({max_turns}).")
                        extra_ctx = (
                            f"\n\n{_format_blackboard_context(blackboard)}"
                            if len(blackboard["messages"]) > 0 or len(blackboard["state"]) > 0
                            else ""
                        )
                        swarm_prompt = f"Goal: {prompt}\nRound: {round_num}/{max_rounds}\nYour role: {key}{extra_ctx}"
                        out = _invoke_member(key, raw_agents[key], swarm_prompt, _build_call_ctx(key, round_num), [], options)
                        if out.get("statePatch"):
                            blackboard["state"].update(out["statePatch"])
                        _record_turn(key, (roles_map.get(key) or {}).get("role") or "swarm-member", swarm_prompt, out, round_num)
                        last_out = out
                        if isinstance(out.get("data"), dict) and out["data"].get("consensus") is True:
                            consensus_reached = True
                            break

                raw_synth = spec.get("_rawSynthesizer") if "_rawSynthesizer" in spec else spec.get("synthesizer")
                if raw_synth is not None:
                    synth_target = _resolve_executable_target(raw_synth, "synthesizer", raw_agents)
                    synth_key = spec.get("synthesizer") if isinstance(spec.get("synthesizer"), str) and spec.get("synthesizer") in raw_agents else "synthesizer"
                    synth_prompt = f"Synthesize the swarm discussion into a clear final response.\n\nGoal: {prompt}\n\n{_format_blackboard_context(blackboard)}"
                    synth_out = _invoke_member(synth_key, synth_target, synth_prompt, _build_call_ctx("synthesizer", max_rounds + 1), [], options)
                    _record_turn("synthesizer", "synthesizer", synth_prompt, synth_out, max_rounds + 1)
                    return _finalize(synth_out["text"], blackboard["state"], synth_out["model"])

                return _finalize(last_out["text"], blackboard["state"], last_out["model"])

            # 5. SUPERVISOR MODE (Default)
            supervisor_key = "supervisor"
            raw_sup = spec.get("_rawSupervisor") if "_rawSupervisor" in spec else spec.get("supervisor")
            supervisor_target = (
                _resolve_executable_target(raw_sup, "supervisor", raw_agents)
                if raw_sup is not None
                else (opts.get("coordinatorAgent") or opts.get("coordinator_agent"))
            )
            if supervisor_target is None:
                first_key = member_keys[0]
                supervisor_key = first_key
                supervisor_target = raw_agents[first_key]
            elif isinstance(spec.get("supervisor"), str) and spec.get("supervisor") in raw_agents:
                supervisor_key = spec["supervisor"]

            specialist_keys = [k for k in member_keys if k != supervisor_key]
            if not specialist_keys:
                raise RuntimeError(
                    "[Liate MultiAgent Error]: Supervisor mode requires at least one specialist member distinct from the supervisor."
                )

            delegations_used = {"count": 0}
            delegation_tools: List[Dict[str, Any]] = []
            for spec_key in specialist_keys:
                role_meta = roles_map.get(spec_key) or {}
                role_desc = role_meta.get("intent") or role_meta.get("role") or "Specialist"

                def _make_delegate_exec(target_k: str, desc_meta: Dict[str, Any]) -> Callable[[Dict[str, Any]], str]:
                    def _exec(args: Dict[str, Any]) -> str:
                        delegations_used["count"] += 1
                        if delegations_used["count"] > max_turns:
                            raise RuntimeError(
                                f"[Liate MultiAgent Error]: Supervisor exceeded maxTurns ({max_turns}) delegation budget."
                            )
                        patch = args.get("statePatch") or args.get("state_patch")
                        if isinstance(patch, dict):
                            blackboard["state"].update(patch)
                        task = str(args.get("task") or prompt)
                        handoff_chain.append(target_k)
                        member_prompt = (
                            f"{task}\n\n{_format_blackboard_context(blackboard)}"
                            if len(blackboard["state"]) > 0 or len(blackboard["messages"]) > 0
                            else task
                        )
                        res = _invoke_member(
                            target_k,
                            raw_agents[target_k],
                            member_prompt,
                            _build_call_ctx(target_k, delegations_used["count"]),
                            [],
                            options,
                        )
                        if res.get("statePatch"):
                            blackboard["state"].update(res["statePatch"])
                        _record_turn(target_k, desc_meta.get("role") or "specialist", task, res, delegations_used["count"])
                        return json.dumps({"agent": target_k, "output": res["text"], "data": res.get("data")})
                    return _exec

                delegation_tools.append({
                    "name": f"delegate_to_{_safe_tool_key(spec_key)}",
                    "description": f"Delegate a subtask to specialist agent '{spec_key}' ({role_desc}).",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "task": {"type": "string", "description": f"Specific task or prompt for '{spec_key}'."},
                            "statePatch": {"type": "object", "description": "Optional shared blackboard updates to pass along."},
                        },
                        "required": ["task"],
                    },
                    "execute": _make_delegate_exec(spec_key, role_meta),
                })

            def _update_bb_exec(args: Dict[str, Any]) -> str:
                patch = args.get("patch")
                if isinstance(patch, dict):
                    blackboard["state"].update(patch)
                return json.dumps({"ok": True, "blackboard": blackboard["state"]})

            blackboard_tool = {
                "name": "update_blackboard",
                "description": "Store shared structured facts into the team's shared blackboard state.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "patch": {"type": "object", "description": "Key-value pairs to merge into blackboard.state."},
                    },
                    "required": ["patch"],
                },
                "execute": _update_bb_exec,
            }

            team_roster_desc = "\n".join(
                f"- {k}: {(roles_map.get(k) or {}).get('intent') or (roles_map.get(k) or {}).get('role') or 'Specialist agent'}"
                for k in specialist_keys
            )
            supervisor_prompt = (
                "You are supervising a specialist multi-agent team.\n"
                f"Available specialists (call via delegate_to_<name>):\n{team_roster_desc}\n\n"
                f"Task: {prompt}"
            )
            sup_out = _invoke_member(
                supervisor_key,
                supervisor_target,
                supervisor_prompt,
                _build_call_ctx(supervisor_key, 0),
                [*delegation_tools, blackboard_tool],
                options,
                bypass_member_orchestration=True,
            )
            if sup_out.get("statePatch"):
                blackboard["state"].update(sup_out["statePatch"])
            _record_turn(supervisor_key, "supervisor", supervisor_prompt, sup_out, 0)
            final_data = sup_out.get("data") if sup_out.get("data") is not None else blackboard["state"]
            return _finalize(sup_out["text"], final_data, sup_out["model"])

        except Exception as err:
            if logger:
                logger.error(
                    team_name,
                    "team.error",
                    {"mode": mode, "error": str(err)},
                    run_id=run_id,
                    duration_ms=(time.perf_counter() - started) * 1000.0,
                    message=str(err),
                )
            raise
