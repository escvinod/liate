"""
Layer [A] Python Directed Acyclic Graph (DAG) Builder, validator, & topological parallel wave runner.
"""
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Dict, List, Optional, Union
import json
import time

from .._cpp_bridge import cpp_aum_validate_dag
from ..checkpoint import DurableRunStore
from .executor import execute_step_spec, with_retries
from .step import Step, _normalize_runtime_step, _serialize
from .template import _utc_now, evaluate_condition


def validate_dag(spec: Dict[str, Any]) -> Dict[str, Any]:
    """
    Validates DAG dependency integrity and strict acyclicity via the native C++23 + Rust AUM core,
    returning topological order, parallel waves, parent/child adjacency, and terminal sinks.
    """
    raw_nodes = spec.get("nodes") or {}
    if not raw_nodes:
        raise RuntimeError("[Liate DAG Error]: DAG must define at least one node in 'nodes'.")

    payload = {
        "nodes": {
            str(nid): {
                "dependsOn": [str(dep) for dep in raw["dependsOn"]]
            }
            if isinstance(raw, dict) and isinstance(raw.get("dependsOn"), list)
            else {}
            for nid, raw in raw_nodes.items()
        },
        "edges": [
            {"from": str(edge["from"]), "to": str(edge["to"])}
            for edge in (spec.get("edges") or [])
        ],
    }

    try:
        return cpp_aum_validate_dag(payload)
    except ValueError as exc:
        msg = str(exc)
        if msg.startswith("[Liate DAG Error]:"):
            raise RuntimeError(msg) from exc
        raise RuntimeError(f"[Liate DAG Error]: {msg}") from exc


class DAG:
    """
    First-class OOP Directed Acyclic Graph (DAG) Builder.
    Enforces strict acyclicity via Kahn's sort and runs independent branches in parallel waves.
    """

    def __init__(self, max_concurrency: Optional[int] = None):
        self.max_concurrency = max_concurrency
        self._raw_nodes: Dict[str, Any] = {}
        self.nodes: Dict[str, Dict[str, Any]] = {}
        self.edges: List[Dict[str, str]] = []

    def set_max_concurrency(self, limit: int) -> "DAG":
        self.max_concurrency = max(1, int(limit))
        return self

    def node(
        self,
        node_id: str,
        step: Union[Step, Dict[str, Any], Callable[..., Any], str],
        depends_on: Optional[Union[str, List[str]]] = None,
        when: Optional[Union[str, Callable[..., Any]]] = None,
    ) -> "DAG":
        runtime_spec = _normalize_runtime_step(step)
        runtime_spec["id"] = node_id
        serial_spec = _serialize(step)
        serial_spec["id"] = node_id

        deps: List[str] = []
        if depends_on is not None:
            deps = [depends_on] if isinstance(depends_on, str) else [str(d) for d in depends_on]
        if isinstance(runtime_spec.get("dependsOn"), list):
            deps = list(dict.fromkeys([*runtime_spec["dependsOn"], *deps]))
        if deps:
            runtime_spec["dependsOn"] = deps
            serial_spec["dependsOn"] = deps

        if when is not None:
            runtime_spec["when"] = when
            serial_spec["when"] = when if not callable(when) else getattr(when, "__name__", "fn")

        self._raw_nodes[node_id] = runtime_spec
        self.nodes[node_id] = serial_spec
        return self

    def edge(self, source: Union[str, List[str]], target: str) -> "DAG":
        sources = [source] if isinstance(source, str) else list(source)
        for src in sources:
            entry = {"from": src, "to": target}
            if entry not in self.edges:
                self.edges.append(entry)
        return self

    def validate(self) -> Dict[str, Any]:
        return validate_dag(self.to_runtime_dict())

    def get_topological_order(self) -> List[str]:
        return list(self.validate()["order"])

    def get_waves(self) -> List[List[str]]:
        return list(self.validate()["waves"])

    def to_runtime_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {"nodes": dict(self._raw_nodes)}
        if self.edges:
            out["edges"] = [dict(e) for e in self.edges]
        if self.max_concurrency is not None:
            out["maxConcurrency"] = self.max_concurrency
        return out

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {"nodes": dict(self.nodes)}
        if self.edges:
            out["edges"] = [dict(e) for e in self.edges]
        if self.max_concurrency is not None:
            out["maxConcurrency"] = self.max_concurrency
        return out


class DAGRunner:
    """Layer [A] Topological Parallel Wave Execution Engine for DAGs."""

    @staticmethod
    def _build_parent_prev(parent_ids: List[str], input_text: str, nodes: Dict[str, Dict[str, Any]]) -> str:
        if not parent_ids:
            return input_text
        if len(parent_ids) == 1:
            return (nodes.get(parent_ids[0]) or {}).get("text", "")
        return json.dumps({pid: (nodes.get(pid) or {}).get("text", "") for pid in parent_ids})

    @staticmethod
    def execute(
        dag_input: Union[DAG, Dict[str, Any]],
        input_text: str,
        ctx: Dict[str, Any],
        options: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        started = time.time()
        opts = options or {}
        d = dag_input.to_runtime_dict() if isinstance(dag_input, DAG) else dict(dag_input)
        topology = validate_dag(d)
        raw_nodes = d.get("nodes") or {}
        max_conc = int(d["maxConcurrency"]) if d.get("maxConcurrency") else 0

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
            "modelUsed": opts.get("model", ctx.get("model", "dag")),
        }
        visited_nodes: List[str] = []
        skipped_nodes: List[str] = []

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
                        state["nodes"][sid] = out
                        state["steps"][sid] = out
                        visited_nodes.append(sid)
                        if isinstance(rec.get("data"), dict) and rec["data"].get("__liateSkipped"):
                            skipped_nodes.append(sid)
                        state["agentSteps"].append({
                            "step": len(state["agentSteps"]) + 1,
                            "thought": f"DAG node '{sid}' ({rec['type']}) [restored]",
                            "output": rec["output"],
                        })
                elif opts.get("resumeOnly"):
                    raise RuntimeError(f"[Liate Durable Error]: DAG run '{rid}' not found in DurableRunStore.")
            elif opts.get("resumeOnly"):
                raise RuntimeError("[Liate Durable Error]: Cannot resume DAG without a runId.")
            if run_record is None:
                run_record = store.create_run(ctx.get("agentName", "agent"), state["input"], rid)
        elif opts.get("resumeOnly"):
            raise RuntimeError("[Liate Durable Error]: Cannot resume DAG without a durable store.")

        step_counter = len(visited_nodes)
        last_executed_id: Optional[str] = visited_nodes[-1] if visited_nodes else None

        try:
            for wave in topology["waves"]:
                chunk_size = max_conc if max_conc > 0 else max(1, len(wave))
                for offset in range(0, len(wave), chunk_size):
                    batch = wave[offset : offset + chunk_size]

                    def _run_node(nid: str) -> Dict[str, Any]:
                        if nid in state["nodes"]:
                            ddata = state["nodes"][nid].get("data") or {}
                            return {
                                "nodeId": nid,
                                "skipped": bool(isinstance(ddata, dict) and ddata.get("__liateSkipped")),
                                "result": state["nodes"][nid],
                                "restored": True,
                            }
                        spec = _normalize_runtime_step(raw_nodes[nid])
                        parent_prev = DAGRunner._build_parent_prev(topology["parents"][nid], input_text, state["nodes"])
                        nstate = dict(state)
                        nstate["prev"] = parent_prev

                        when_cond = raw_nodes[nid].get("when") if isinstance(raw_nodes[nid], dict) else None
                        if when_cond is not None:
                            outcome = evaluate_condition(when_cond, nstate).strip().lower()
                            if outcome in ("false", "skip"):
                                return {
                                    "nodeId": nid,
                                    "skipped": True,
                                    "result": {"text": "", "data": {"__liateSkipped": True}},
                                    "restored": False,
                                }

                        retries = max(0, int(spec.get("retries") or 0))
                        res = with_retries(
                            retries,
                            lambda s=spec, id_=nid, ns=nstate: execute_step_spec(s, id_, ns, ctx, opts),
                        )
                        if nstate.get("modelUsed") and nstate["modelUsed"] != state["modelUsed"]:
                            state["modelUsed"] = nstate["modelUsed"]
                        return {"nodeId": nid, "skipped": False, "result": res, "restored": False}

                    with ThreadPoolExecutor(max_workers=max(1, len(batch))) as pool:
                        futures = [pool.submit(_run_node, nid) for nid in batch]
                        batch_results = [f.result() for f in futures]

                    for item in batch_results:
                        if item["restored"]:
                            continue
                        nid = item["nodeId"]
                        state["nodes"][nid] = item["result"]
                        state["steps"][nid] = item["result"]
                        visited_nodes.append(nid)
                        if item["skipped"]:
                            skipped_nodes.append(nid)
                        else:
                            last_executed_id = nid
                            state["prev"] = item["result"]["text"]

                        nspec = raw_nodes.get(nid)
                        ntype = "skipped" if item["skipped"] else ((nspec.get("type") if isinstance(nspec, dict) else None) or "agent")
                        state["agentSteps"].append({
                            "step": len(state["agentSteps"]) + 1,
                            "thought": f"DAG node '{nid}' ({ntype})",
                            "output": item["result"]["text"],
                        })
                        if store is not None and run_record is not None:
                            store.save_step_result(
                                run_record["runId"],
                                step_counter,
                                {
                                    "stepId": nid,
                                    "type": f"dag_{ntype}",
                                    "output": item["result"]["text"],
                                    "data": item["result"].get("data"),
                                    "completedAt": _utc_now(),
                                },
                                dict(state["sharedState"]),
                            )
                            step_counter += 1

            active_terminals = [nid for nid in topology["terminals"] if nid not in skipped_nodes]
            if len(active_terminals) == 1:
                final_text = (state["nodes"].get(active_terminals[0]) or {}).get("text", "")
            elif len(active_terminals) > 1:
                final_text = json.dumps({nid: (state["nodes"].get(nid) or {}).get("text", "") for nid in active_terminals})
            elif last_executed_id:
                final_text = (state["nodes"].get(last_executed_id) or {}).get("text", "")
            else:
                final_text = ""

            if store is not None and run_record is not None:
                store.update_run_status(
                    run_record["runId"],
                    "completed",
                    final_output=final_text,
                    shared_state=dict(state["sharedState"]),
                )
            return {
                "text": final_text,
                "data": state["sharedState"] if state["sharedState"] else None,
                "steps": state["agentSteps"],
                "totalSteps": len(state["agentSteps"]),
                "model": state["modelUsed"],
                "durationMs": (time.time() - started) * 1000.0,
                "finishReason": "stop",
                "runId": run_record["runId"] if run_record else None,
                "nodeOutputs": state["nodes"],
                "waves": topology["waves"],
                "visitedNodes": visited_nodes,
                "skippedNodes": skipped_nodes,
                "state": state["sharedState"],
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
