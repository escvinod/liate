"""
Core Engine: OM (Orchestration Module)
Matches AUM (Agent Unified Module) specification across 5 architectural layers:
L[LM] · I[ntegration] · A[gent] · T[ools] · E[nvironment]
"""
from typing import Any, Callable, Dict, Iterator, List, Optional, Union
import json
import os
import time

from .checkpoint import (
    CheckpointStore,
    DurableRunStore,
    default_checkpoint_store,
    resolve_checkpoint_dir,
)
from .client import AgentRunResult, LiateApiClient
from .fs import builtin_fs_tool
from .logs import AgentLogger, default_agent_logger
from .version import assert_min_version
from .orchestration import (
    DAG,
    DAGRunner,
    Graph,
    GraphRunner,
    MultiAgent,
    MultiAgentRunner,
    PLAN_APPROVAL_TOOL,
    PLAN_CHECKPOINT_MARKER,
    Plan,
    PlannerRunner,
    Step,
    Workflow,
    WorkflowRunner,
    has_local_callables,
    validate_multi_agent_spec,
)


def _extract_local_tools(raw_t: Any) -> Dict[str, Callable[..., Any]]:
    tools: Dict[str, Callable[..., Any]] = {}
    items = raw_t if isinstance(raw_t, list) else []
    if isinstance(raw_t, dict) and isinstance(raw_t.get("builtin"), list):
        items = [f"builtin:{b}" if not str(b).startswith("builtin:") else str(b) for b in raw_t["builtin"]]
    for item in items:
        if isinstance(item, str) and item.strip().lower() in ("builtin:fs", "builtin:*", "fs"):
            tools["fs"] = builtin_fs_tool["execute"]
        elif callable(item):
            tools[getattr(item, "__name__", f"tool_{len(tools)}")] = item
        elif isinstance(item, dict) and item.get("name") and callable(item.get("execute")):
            tools[str(item["name"])] = item["execute"]
    return tools


def _sanitize_tools_for_json(raw_t: Any) -> Any:
    if raw_t is None:
        return []
    if isinstance(raw_t, list):
        out: List[Any] = []
        for item in raw_t:
            if callable(item):
                continue
            if isinstance(item, dict):
                cleaned = {k: v for k, v in item.items() if k != "execute" and not callable(v)}
                if cleaned:
                    out.append(cleaned)
            else:
                out.append(item)
        return out
    if isinstance(raw_t, dict):
        return {k: v for k, v in raw_t.items() if not callable(v)}
    return raw_t


def _dict_to_result(res: Dict[str, Any], agent_name: str) -> AgentRunResult:
    return AgentRunResult(
        response=str(res.get("text") or ""),
        steps=res.get("steps") or [],
        execution_time_ms=float(res.get("durationMs") or 0.0),
        agent=agent_name,
        data=res.get("data"),
        finish_reason=str(res.get("finishReason") or "stop"),
        checkpoint_id=res.get("checkpointId"),
        pending_approval=res.get("pendingApproval"),
        run_id=res.get("runId"),
        plan=res.get("plan"),
        raw=res,
    )


class liate:
    """
    OM (Orchestration Module) — Python OOP Base Class for AI Agents.
    Supports pure LIATE authoring across 3 styles (`L·I·A·T·E`, `LLM·Integration·Agent·Tools·Environment`, lowercase),
    plus both OpenLiate runtime HTTP execution and native Python Step/Workflow/Graph/Plan execution.
    """
    L: Optional[Union[str, Dict[str, Any]]] = None
    I: Optional[Dict[str, Any]] = None
    A: Optional[Union[str, Dict[str, Any]]] = None
    T: Optional[Union[List[Any], Dict[str, Any]]] = None
    E: Optional[Dict[str, Any]] = None

    LLM: Optional[Union[str, Dict[str, Any]]] = None
    Integration: Optional[Dict[str, Any]] = None
    Agent: Optional[Union[str, Dict[str, Any]]] = None
    Tools: Optional[Union[List[Any], Dict[str, Any]]] = None
    Environment: Optional[Dict[str, Any]] = None

    llm: Optional[Union[str, Dict[str, Any]]] = None
    integration: Optional[Dict[str, Any]] = None
    agent: Optional[Union[str, Dict[str, Any]]] = None
    tools: Optional[Union[List[Any], Dict[str, Any]]] = None
    environment: Optional[Dict[str, Any]] = None

    def __init__(self, endpoint: Optional[str] = None):
        self._endpoint = endpoint or os.environ.get("OPENLIATE_ENDPOINT", "http://localhost:7071")
        self._client = LiateApiClient(endpoint=self._endpoint)
        self._durable_store: Optional[DurableRunStore] = None
        self._checkpoint_store: Optional[CheckpointStore] = None
        self._logger: Optional[AgentLogger] = None

    def _raw_layers(self) -> Dict[str, Any]:
        l_val = self.L if self.L is not None else (self.LLM if self.LLM is not None else self.llm)
        i_val = self.I if self.I is not None else (self.Integration if self.Integration is not None else self.integration)
        a_val = self.A if self.A is not None else (self.Agent if self.Agent is not None else self.agent)
        t_val = self.T if self.T is not None else (self.Tools if self.Tools is not None else self.tools)
        e_val = self.E if self.E is not None else (self.Environment if self.Environment is not None else self.environment)
        return {"L": l_val, "I": i_val, "A": a_val, "T": t_val, "E": e_val}

    def _get_agent_name(self, raw_a: Any) -> str:
        if isinstance(raw_a, str) and raw_a:
            return raw_a
        if isinstance(raw_a, dict) and raw_a.get("name"):
            return str(raw_a["name"])
        return self.__class__.__name__

    def _collect_env_secrets(self) -> List[str]:
        raw_e = self._raw_layers()["E"]
        secrets: List[str] = []
        if isinstance(raw_e, dict):
            for k, v in raw_e.items():
                if k == "logs" and not isinstance(v, str):
                    continue
                if isinstance(v, str):
                    resolved = os.environ.get(v[1:], "") if v.startswith("$") else v
                    if resolved:
                        secrets.append(resolved)
        return secrets

    def get_logger(self, opts: Optional[Dict[str, Any]] = None) -> AgentLogger:
        if opts and isinstance(opts.get("logger"), AgentLogger):
            logger = opts["logger"]
            logger.register_secrets(self._collect_env_secrets())
            return logger
        if self._logger is None:
            layers = self._raw_layers()
            raw_a = layers["A"]
            raw_e = layers["E"]
            logs_cfg = None
            if isinstance(raw_a, dict) and "logs" in raw_a:
                logs_cfg = raw_a["logs"]
            elif isinstance(raw_e, dict) and "logs" in raw_e:
                logs_cfg = raw_e["logs"]
            if logs_cfg is not None:
                self._logger = AgentLogger(logs_cfg, self._collect_env_secrets())
            else:
                self._logger = default_agent_logger
        self._logger.register_secrets(self._collect_env_secrets())
        return self._logger

    def get_logs(self, **filters: Any) -> List[Dict[str, Any]]:
        agent_name = filters.pop("agent_name", None) or self._get_agent_name(self._raw_layers()["A"])
        return self.get_logger().query(agent_name=agent_name, **filters)

    @staticmethod
    def _remote_safe_options(opts: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        if not opts:
            return None
        non_serializable = {"logger", "checkpointStore", "durableStore", "llm_runner", "planner_fn", "local"}
        cleaned = {k: v for k, v in opts.items() if k not in non_serializable}
        return cleaned or None

    def _get_durable_store(self, opts: Optional[Dict[str, Any]] = None) -> Optional[DurableRunStore]:
        if opts and opts.get("durableStore") is not None:
            return opts["durableStore"]
        if self._durable_store is not None:
            return self._durable_store
        raw_a = self._raw_layers()["A"]
        configured_durable = raw_a.get("durable") if isinstance(raw_a, dict) else None
        opt_durable = opts.get("durable") if opts else None
        if isinstance(opt_durable, str) and opt_durable.strip():
            target: Union[str, bool] = opt_durable
        elif configured_durable:
            target = configured_durable
        elif opt_durable:
            target = ".liate/durable.db"
        else:
            return None
        self._durable_store = DurableRunStore(target if isinstance(target, str) else ".liate/durable.db")
        return self._durable_store

    def _resolve_checkpoint_store(self, opts: Optional[Dict[str, Any]] = None) -> CheckpointStore:
        if opts and opts.get("checkpointStore") is not None:
            return opts["checkpointStore"]
        raw_a = self._raw_layers()["A"]
        durable = raw_a.get("durable") if isinstance(raw_a, dict) else None
        if isinstance(durable, str) and durable.strip().removeprefix("sqlite://") == ":memory:":
            if self._checkpoint_store is None:
                self._checkpoint_store = CheckpointStore()
            return self._checkpoint_store
        cdir = resolve_checkpoint_dir(durable)
        if cdir:
            if self._checkpoint_store is None:
                self._checkpoint_store = CheckpointStore(cdir)
            return self._checkpoint_store
        return default_checkpoint_store

    def to_module(self) -> Dict[str, Any]:
        """Exports the declarative AUM (Agent Unified Module) dictionary."""
        layers = self._raw_layers()
        l_val = layers["L"]
        if not l_val:
            raise ValueError(
                f"[OpenLiate Error]: Missing required Layer [L] (LLM) in class '{self.__class__.__name__}'. "
                f"Declare 'llm' (or shorthand 'L') on your class. OpenLiate never hardcodes silent model defaults."
            )

        name = self.__class__.__name__
        raw_a = layers["A"] or {"name": name}
        if isinstance(raw_a, str):
            agent_a: Dict[str, Any] = {"name": raw_a}
        else:
            agent_a = dict(raw_a)
            min_liate = agent_a.get("minLiateVersion") or agent_a.get("min_liate_version")
            if isinstance(min_liate, str) and min_liate.strip():
                assert_min_version(min_liate, f"Agent '{agent_a.get('name', name)}'")
            for key in ("workflow", "dag", "graph", "plan", "team"):
                val = agent_a.get(key)
                if hasattr(val, "to_dict") and callable(val.to_dict):
                    agent_a[key] = val.to_dict()
                elif isinstance(val, list):
                    agent_a[key] = [
                        item.to_dict() if hasattr(item, "to_dict") and callable(item.to_dict) else item
                        for item in val
                    ]
            if isinstance(agent_a.get("team"), dict):
                validate_multi_agent_spec(agent_a["team"])

        return {
            "L": l_val,
            "I": layers["I"] or {},
            "A": agent_a,
            "T": _sanitize_tools_for_json(layers["T"]),
            "E": layers["E"] or {},
        }

    def _build_runtime_ctx(self, opts: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        layers = self._raw_layers()
        raw_a = layers["A"]
        agent_name = self._get_agent_name(raw_a)
        sub_agents = raw_a.get("subAgents", []) if isinstance(raw_a, dict) else []
        sub_names = [s.get("name") for s in sub_agents if isinstance(s, dict) and s.get("name")]
        local_tools = _extract_local_tools(layers["T"])

        def _invoke_agent(prompt_text: str, step_opts: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
            merged = dict(step_opts or {})
            logger = self.get_logger(opts)
            step_start = time.time()
            logger.info(agent_name, "agent.start", {"model": layers["L"] if isinstance(layers["L"], str) else "remote", "promptPreview": prompt_text[:200]}, run_id=merged.get("runId"))
            try:
                if opts and callable(opts.get("llm_runner")):
                    out = opts["llm_runner"](prompt_text, merged)
                    res_dict = out if isinstance(out, dict) else {"text": str(out)}
                else:
                    module = self.to_module()
                    res = self._client.run(module=module, prompt=prompt_text, options=self._remote_safe_options(merged))
                    res_dict = {"text": res.response, "data": res.data, "model": res.raw.get("model", layers["L"])}
                logger.info(agent_name, "agent.end", {"model": res_dict.get("model")}, run_id=merged.get("runId"), duration_ms=(time.time() - step_start) * 1000.0)
                return res_dict
            except Exception as err:
                logger.error(agent_name, "agent.error", {"error": str(err)}, run_id=merged.get("runId"), duration_ms=(time.time() - step_start) * 1000.0, message=str(err))
                raise

        def _invoke_subagent(name: str, prompt_text: str, step_opts: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
            merged = {**(step_opts or {}), "subAgent": name}
            return _invoke_agent(prompt_text, merged)

        wrapped_tools: Dict[str, Callable[..., Any]] = {}
        active_logger = self.get_logger(opts)
        for tname, tfn in local_tools.items():
            def _make_logged_tool(fn_name: str, fn_impl: Callable[..., Any]) -> Callable[..., Any]:
                def _logged_call(*args: Any, **kwargs: Any) -> Any:
                    t_start = time.time()
                    logged_args = args[0] if len(args) == 1 and isinstance(args[0], dict) and not kwargs else ({"args": list(args), **kwargs} if args else kwargs)
                    active_logger.info(agent_name, "tool.call", {"tool": fn_name, "arguments": logged_args})
                    try:
                        out = fn_impl(*args, **kwargs)
                        active_logger.info(agent_name, "tool.result", {"tool": fn_name, "resultPreview": str(out)[:500]}, duration_ms=(time.time() - t_start) * 1000.0)
                        return out
                    except Exception as err:
                        active_logger.error(agent_name, "tool.error", {"tool": fn_name, "error": str(err)}, duration_ms=(time.time() - t_start) * 1000.0, message=str(err))
                        raise
                return _logged_call
            wrapped_tools[tname] = _make_logged_tool(tname, tfn)

        return {
            "agentName": agent_name,
            "model": layers["L"] if isinstance(layers["L"], str) else "remote",
            "tools": wrapped_tools,
            "subAgentNames": sub_names,
            "durableStore": self._get_durable_store(opts),
            "logger": active_logger,
            "run_agent": _invoke_agent,
            "run_subagent": _invoke_subagent,
        }

    def run(
        self,
        prompt: str,
        session_id: Optional[str] = None,
        output_schema: Optional[Any] = None,
        options: Optional[Dict[str, Any]] = None,
    ) -> AgentRunResult:
        """
        Executes the agent via native Python orchestration (when local Step/fn/tools exist)
        or delegates cleanly to the OpenLiate API /run endpoint.
        """
        opts = dict(options or {})
        raw_a = self._raw_layers()["A"]
        raw_a_dict = raw_a if isinstance(raw_a, dict) else {}
        local_tools = _extract_local_tools(self._raw_layers()["T"])

        if not opts.get("subAgent"):
            raw_team = raw_a_dict.get("team")
            if raw_team is not None and not opts.get("bypassTeam"):
                if isinstance(raw_team, MultiAgent) or has_local_callables(raw_team) or local_tools or opts.get("local") or opts.get("llm_runner"):
                    return self.run_team(prompt, opts)

            raw_dag = raw_a_dict.get("dag")
            if raw_dag is not None and not opts.get("bypassDAG"):
                if has_local_callables(raw_dag) or local_tools or opts.get("local") or opts.get("llm_runner"):
                    return self.run_dag(prompt, opts)

            raw_graph = raw_a_dict.get("graph")
            if raw_graph is not None and not opts.get("bypassGraph"):
                if has_local_callables(raw_graph) or local_tools or opts.get("local") or opts.get("llm_runner"):
                    return self.run_graph(prompt, opts)

            raw_wf = raw_a_dict.get("workflow")
            if raw_wf and not opts.get("bypassWorkflow"):
                if has_local_callables(raw_wf) or local_tools or opts.get("local") or opts.get("llm_runner"):
                    return self.run_workflow(prompt, opts)

            raw_plan = raw_a_dict.get("plan")
            if raw_plan and not opts.get("bypassPlan"):
                if isinstance(raw_plan, Plan) or (isinstance(raw_plan, dict) and "steps" in raw_plan):
                    if has_local_callables(raw_plan) or local_tools or opts.get("local") or opts.get("llm_runner"):
                        p = raw_plan if isinstance(raw_plan, Plan) else Plan(
                            goal=prompt or str(raw_plan.get("goal") or ""),
                            steps=raw_plan.get("steps") or [],
                            config=raw_plan.get("config"),
                        )
                        if prompt:
                            p = Plan(goal=prompt, steps=p._raw_steps, config=p.config)
                        return self.execute_plan(p, opts)

        module = self.to_module()
        effective_prompt = prompt
        if output_schema is not None:
            if hasattr(output_schema, "model_json_schema"):
                schema_dict = output_schema.model_json_schema()
            elif isinstance(output_schema, dict):
                schema_dict = output_schema
            else:
                schema_dict = {"type": "object"}
            module["A"]["outputSchema"] = schema_dict
            effective_prompt = (
                f"{prompt}\n\n[STRUCTURED OUTPUT CONTRACT]: Respond ONLY with raw valid JSON matching:\n"
                f"{json.dumps(schema_dict)}"
            )

        agent_name = self._get_agent_name(raw_a)
        logger = self.get_logger(opts)
        run_id = opts.get("runId")
        start_t = time.time()
        logger.info(
            agent_name,
            "agent.start",
            {"model": module["L"] if isinstance(module["L"], str) else "multi", "promptPreview": prompt[:200]},
            run_id=run_id,
            session_id=session_id,
        )
        try:
            res = self._client.run(
                module=module,
                prompt=effective_prompt,
                session_id=session_id,
                options=self._remote_safe_options(opts),
            )
            if output_schema is not None and hasattr(output_schema, "model_validate_json"):
                cleaned = res.text.strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip()
                res.data = output_schema.model_validate_json(cleaned)  # type: ignore[attr-defined]
            logger.info(
                agent_name,
                "agent.end",
                {"finishReason": res.finish_reason, "totalSteps": len(res.steps)},
                run_id=run_id or res.run_id,
                session_id=session_id,
                duration_ms=res.execution_time_ms or (time.time() - start_t) * 1000.0,
            )
            return res
        except Exception as err:
            logger.error(
                agent_name,
                "agent.error",
                {"error": str(err)},
                run_id=run_id,
                session_id=session_id,
                duration_ms=(time.time() - start_t) * 1000.0,
                message=str(err),
            )
            raise

    def run_workflow(self, input_text: str, options: Optional[Dict[str, Any]] = None) -> AgentRunResult:
        raw_a = self._raw_layers()["A"]
        raw_wf = raw_a.get("workflow") if isinstance(raw_a, dict) else None
        if not raw_wf:
            raise ValueError(f"[Liate Workflow Error]: Agent '{self._get_agent_name(raw_a)}' has no A.workflow defined.")
        ctx = self._build_runtime_ctx(options)
        logger: AgentLogger = ctx["logger"]
        run_id = (options or {}).get("runId")
        start_t = time.time()
        logger.info(ctx["agentName"], "workflow.start", {"runId": run_id}, run_id=run_id)
        try:
            res = WorkflowRunner.execute(raw_wf, input_text, ctx, options)
            logger.info(ctx["agentName"], "workflow.end", {"runId": res.get("runId"), "completedSteps": len(res.get("steps") or [])}, run_id=res.get("runId") or run_id, duration_ms=res.get("durationMs") or (time.time() - start_t) * 1000.0)
            return _dict_to_result(res, ctx["agentName"])
        except Exception as err:
            logger.error(ctx["agentName"], "workflow.error", {"error": str(err)}, run_id=run_id, duration_ms=(time.time() - start_t) * 1000.0, message=str(err))
            raise

    def resume_workflow(self, run_id: str, options: Optional[Dict[str, Any]] = None) -> AgentRunResult:
        store = self._get_durable_store(options)
        if store is not None:
            if store.get_run(run_id) is None:
                raise RuntimeError(f"[Liate Durable Error]: Workflow run '{run_id}' not found in DurableRunStore.")
            return self.run_workflow("", {**(options or {}), "durable": True, "runId": run_id, "resumeOnly": True})
        return self._client.resume_workflow(run_id, module=self.to_module(), options=options)

    def run_dag(self, input_text: str, options: Optional[Dict[str, Any]] = None) -> AgentRunResult:
        raw_a = self._raw_layers()["A"]
        raw_dag = raw_a.get("dag") if isinstance(raw_a, dict) else None
        if not raw_dag:
            raise ValueError(f"[Liate DAG Error]: Agent '{self._get_agent_name(raw_a)}' has no A.dag defined.")
        ctx = self._build_runtime_ctx(options)
        logger: AgentLogger = ctx["logger"]
        run_id = (options or {}).get("runId")
        start_t = time.time()
        logger.info(ctx["agentName"], "dag.start", {"runId": run_id}, run_id=run_id)
        try:
            res = DAGRunner.execute(raw_dag, input_text, ctx, options)
            logger.info(ctx["agentName"], "dag.end", {"runId": res.get("runId"), "waves": len(res.get("waves") or [])}, run_id=res.get("runId") or run_id, duration_ms=res.get("durationMs") or (time.time() - start_t) * 1000.0)
            return _dict_to_result(res, ctx["agentName"])
        except Exception as err:
            logger.error(ctx["agentName"], "dag.error", {"error": str(err)}, run_id=run_id, duration_ms=(time.time() - start_t) * 1000.0, message=str(err))
            raise

    def resume_dag(self, run_id: str, options: Optional[Dict[str, Any]] = None) -> AgentRunResult:
        store = self._get_durable_store(options)
        if store is not None:
            if store.get_run(run_id) is None:
                raise RuntimeError(f"[Liate Durable Error]: DAG run '{run_id}' not found in DurableRunStore.")
            return self.run_dag("", {**(options or {}), "durable": True, "runId": run_id, "resumeOnly": True})
        return self._client.resume_dag(run_id, module=self.to_module(), options=options)

    def run_graph(self, input_text: str, options: Optional[Dict[str, Any]] = None) -> AgentRunResult:
        raw_a = self._raw_layers()["A"]
        raw_graph = raw_a.get("graph") if isinstance(raw_a, dict) else None
        if not raw_graph:
            raise ValueError(f"[Liate Graph Error]: Agent '{self._get_agent_name(raw_a)}' has no A.graph defined.")
        ctx = self._build_runtime_ctx(options)
        logger: AgentLogger = ctx["logger"]
        run_id = (options or {}).get("runId")
        start_t = time.time()
        logger.info(ctx["agentName"], "graph.start", {"runId": run_id}, run_id=run_id)
        try:
            res = GraphRunner.execute(raw_graph, input_text, ctx, options)
            logger.info(ctx["agentName"], "graph.end", {"runId": res.get("runId"), "iterations": res.get("iterations"), "visitedNodes": res.get("visitedNodes")}, run_id=res.get("runId") or run_id, duration_ms=res.get("durationMs") or (time.time() - start_t) * 1000.0)
            return _dict_to_result(res, ctx["agentName"])
        except Exception as err:
            logger.error(ctx["agentName"], "graph.error", {"error": str(err)}, run_id=run_id, duration_ms=(time.time() - start_t) * 1000.0, message=str(err))
            raise

    def resume_graph(self, run_id: str, options: Optional[Dict[str, Any]] = None) -> AgentRunResult:
        store = self._get_durable_store(options)
        if store is not None:
            if store.get_run(run_id) is None:
                raise RuntimeError(f"[Liate Durable Error]: Graph run '{run_id}' not found in DurableRunStore.")
            return self.run_graph("", {**(options or {}), "durable": True, "runId": run_id, "resumeOnly": True})
        return self._client.resume_graph(run_id, module=self.to_module(), options=options)

    def plan(self, goal: str, options: Optional[Dict[str, Any]] = None) -> Plan:
        opts = options or {}
        raw_a = self._raw_layers()["A"]
        cfg = raw_a.get("plan") if isinstance(raw_a, dict) and isinstance(raw_a.get("plan"), dict) else None
        if callable(opts.get("planner_fn")):
            spec = opts["planner_fn"](goal)
            return spec if isinstance(spec, Plan) else Plan(goal, spec.get("steps", []), cfg)
        spec = self._client.plan(self.to_module(), goal, options=opts or None)
        return Plan(goal=str(spec.get("goal") or goal), steps=spec.get("steps") or [], config=spec.get("config") or cfg)

    def run_team(self, prompt: str, options: Optional[Dict[str, Any]] = None) -> AgentRunResult:
        """Executes the Layer [A] MultiAgent team topology across specialists."""
        opts = dict(options or {})
        raw_a = self._raw_layers()["A"]
        team_spec = raw_a.get("team") if isinstance(raw_a, dict) else getattr(raw_a, "team", None)
        if team_spec is None:
            raise ValueError("[Liate MultiAgent Error]: This agent does not define a Layer [A] 'team' configuration.")
        agent_name = self._get_agent_name(raw_a)
        logger = opts.get("logger") or self.get_logger(opts)
        res = MultiAgentRunner.execute(
            team_spec,
            prompt,
            {
                **opts,
                "logger": logger,
                "coordinatorAgent": opts.get("coordinatorAgent") or opts.get("coordinator_agent") or self,
            },
        )
        return _dict_to_result(res, agent_name)

    def execute_plan(self, plan_input: Union[Plan, Dict[str, Any]], options: Optional[Dict[str, Any]] = None) -> AgentRunResult:
        opts = dict(options or {})
        store = self._resolve_checkpoint_store(opts)
        opts["checkpointStore"] = store
        ctx = self._build_runtime_ctx(opts)
        if callable(opts.get("planner_fn")):
            ctx["generate_plan"] = lambda goal, failure=None: opts["planner_fn"](goal, failure)
        logger: AgentLogger = ctx["logger"]
        run_id = opts.get("runId")
        start_t = time.time()
        logger.info(ctx["agentName"], "plan.execute.start", {"runId": run_id}, run_id=run_id)
        try:
            res = PlannerRunner.execute_plan(plan_input, ctx, opts)
            logger.info(ctx["agentName"], "plan.execute.end", {"finishReason": res.get("finishReason"), "totalSteps": len(res.get("steps") or [])}, run_id=run_id, duration_ms=res.get("durationMs") or (time.time() - start_t) * 1000.0)
            return _dict_to_result(res, ctx["agentName"])
        except Exception as err:
            logger.error(ctx["agentName"], "plan.execute.error", {"error": str(err)}, run_id=run_id, duration_ms=(time.time() - start_t) * 1000.0, message=str(err))
            raise

    def resume(
        self,
        checkpoint_id: str,
        approved: bool = True,
        reason: Optional[str] = None,
        updated_args: Optional[Dict[str, Any]] = None,
        options: Optional[Dict[str, Any]] = None,
    ) -> AgentRunResult:
        agent_name = self._get_agent_name(self._raw_layers()["A"])
        self.get_logger(options).info(agent_name, "hitl.resume", {"checkpointId": checkpoint_id, "approved": approved, **({"reason": reason} if reason else {})})
        store = self._resolve_checkpoint_store(options)
        saved = store.get(checkpoint_id)
        if (
            saved is not None
            and saved.get("systemInstruction") == PLAN_CHECKPOINT_MARKER
            and (saved.get("pendingToolCalls") or [{}])[0].get("name") == PLAN_APPROVAL_TOOL
        ):
            if saved.get("status") != "paused":
                raise RuntimeError(f"[Liate HITL]: Plan checkpoint '{checkpoint_id}' is already '{saved.get('status')}'.")
            if not approved:
                store.save({**saved, "status": "rejected"})
                return AgentRunResult(
                    response=reason or "Plan execution rejected by reviewer.",
                    finish_reason="stop",
                    agent=self._get_agent_name(self._raw_layers()["A"]),
                )
            raw_args = saved["pendingToolCalls"][0].get("arguments") or {}
            upd = (updated_args or {}).get("plan") or (updated_args or {}).get(PLAN_APPROVAL_TOOL) or {}
            raw_a = self._raw_layers()["A"]
            raw_plan = raw_a.get("plan") if isinstance(raw_a, dict) else None
            cfg = raw_plan.config if isinstance(raw_plan, Plan) else (raw_plan if isinstance(raw_plan, dict) else None)
            next_plan = Plan(
                goal=upd.get("goal", raw_args.get("goal", "")),
                steps=upd.get("steps", raw_args.get("steps", [])),
                config=cfg,
            )
            store.save({**saved, "status": "completed"})
            return self.execute_plan(next_plan, {**(options or {}), "checkpointStore": store, "planApproved": True})

        return self._client.resume(
            checkpoint_id=checkpoint_id,
            approved=approved,
            reason=reason,
            updated_args=updated_args,
            module=self.to_module(),
            options=options,
        )

    def run_native(self, prompt: str, model_tag: str = "") -> AgentRunResult:
        """Executes the agent directly in the native C++23 + Rust engine (`liate.dll` / `libliate.so`)."""
        from ._cpp_bridge import cpp_run_spec

        res = cpp_run_spec(self.to_module(), prompt, model_tag)
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "[Liate C++ Bridge]: Native execution failed.")
        return AgentRunResult(
            response=str(res.get("text") or ""),
            steps=[],
            execution_time_ms=float(res.get("durationMs") or 0.0),
            agent=self._get_agent_name(self._raw_layers()["A"]),
            finish_reason="paused_for_approval" if res.get("paused") else "stop",
            checkpoint_id=res.get("checkpointId"),
            run_id=res.get("runId"),
            raw=res,
        )

    def stream(self, prompt: str, session_id: Optional[str] = None) -> Iterator[Dict[str, Any]]:
        """Streams live SSE token and step events via OpenLiate /stream API."""
        return self._client.stream(module=self.to_module(), prompt=prompt, session_id=session_id)

    async def arun(self, prompt: str, session_id: Optional[str] = None) -> AgentRunResult:
        """Asynchronously executes the agent via OpenLiate Liate API."""
        return await self._client.arun(module=self.to_module(), prompt=prompt, session_id=session_id)

    def close(self) -> None:
        if self._durable_store is not None:
            self._durable_store.close()
            self._durable_store = None
