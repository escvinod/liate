"""
Layer [A] Python Directed/Cyclic State Graph Builder & Execution Engine.
"""
from typing import Any, Callable, Dict, List, Optional, Union
import time

from ..checkpoint import DurableRunStore
from .executor import execute_step_spec, with_retries
from .step import Step, _normalize_runtime_step, _serialize
from .template import END, _utc_now, evaluate_condition


class Graph:
    """Fluent OOP Directed/Cyclic State Graph builder supporting declarative and native Python execution."""

    def __init__(self, entry: str = "", max_iterations: int = 25):
        self.entry = entry
        self.max_iterations = max_iterations
        self._raw_nodes: Dict[str, Any] = {}
        self._raw_edges: List[Dict[str, Any]] = []
        self.nodes: Dict[str, Dict[str, Any]] = {}
        self.edges: List[Dict[str, Any]] = []

    def set_entry(self, node_id: str) -> "Graph":
        self.entry = node_id
        return self

    def node(self, node_id: str, step: Union[Step, Dict[str, Any], Callable[..., Any], str]) -> "Graph":
        runtime_spec = _normalize_runtime_step(step)
        runtime_spec["id"] = node_id
        self._raw_nodes[node_id] = runtime_spec

        serial_spec = _serialize(step)
        serial_spec["id"] = node_id
        self.nodes[node_id] = serial_spec

        if not self.entry:
            self.entry = node_id
        return self

    def edge(self, source: str, target: str) -> "Graph":
        e = {"from": source, "to": target}
        self._raw_edges.append(e)
        self.edges.append(dict(e))
        return self

    def conditional_edge(
        self,
        source: str,
        condition: Union[str, Callable[..., Any]],
        routes: Optional[Dict[str, str]] = None,
        default_target: Optional[str] = None,
    ) -> "Graph":
        raw_edge: Dict[str, Any] = {"from": source, "condition": condition}
        serial_edge: Dict[str, Any] = {"from": source, "condition": condition if not callable(condition) else getattr(condition, "__name__", "fn")}
        if routes is not None:
            raw_edge["routes"] = dict(routes)
            serial_edge["routes"] = dict(routes)
        if default_target is not None:
            raw_edge["defaultTarget"] = default_target
            serial_edge["defaultTarget"] = default_target
        self._raw_edges.append(raw_edge)
        self.edges.append(serial_edge)
        return self

    def to_runtime_dict(self) -> Dict[str, Any]:
        return {
            "entry": self.entry,
            "maxIterations": self.max_iterations,
            "nodes": dict(self._raw_nodes),
            "edges": list(self._raw_edges),
        }

    def to_dict(self) -> Dict[str, Any]:
        return {
            "entry": self.entry,
            "maxIterations": self.max_iterations,
            "nodes": dict(self.nodes),
            "edges": list(self.edges),
        }


class GraphRunner:
    """Layer [A] Python Directed/Cyclic State Graph Execution Engine."""

    @staticmethod
    def _resolve_next(from_node: str, edges: List[Dict[str, Any]], state: Dict[str, Any]) -> str:
        outgoing = [e for e in edges if e.get("from") == from_node]
        if not outgoing:
            return END
        for edge in outgoing:
            if edge.get("condition"):
                key = evaluate_condition(edge["condition"], state)
                routes = edge.get("routes")
                if isinstance(routes, dict):
                    if key in routes:
                        return routes[key]
                    if edge.get("defaultTarget"):
                        return edge["defaultTarget"]
                    continue
                default_t = edge.get("defaultTarget")
                if key:
                    return key
                if default_t:
                    return default_t
                raise RuntimeError(f"[Liate Graph Error]: Conditional edge from '{from_node}' returned empty target.")
            if edge.get("to"):
                return edge["to"]
        raise RuntimeError(f"[Liate Graph Error]: No outgoing edge matched from node '{from_node}'.")

    @staticmethod
    def execute(
        graph_input: Union[Graph, Dict[str, Any]],
        input_text: str,
        ctx: Dict[str, Any],
        options: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        started = time.time()
        opts = options or {}
        g = graph_input.to_runtime_dict() if isinstance(graph_input, Graph) else dict(graph_input)
        entry = g.get("entry") or ""
        nodes = g.get("nodes") or {}
        edges = g.get("edges") or []
        max_iter = max(1, int(g.get("maxIterations") or 25))

        if not entry or entry not in nodes:
            raise RuntimeError(f"[Liate Graph Error]: Entry node '{entry or '(none)'}' is missing from Graph.nodes.")
        for edge in edges:
            if edge.get("from") not in nodes:
                raise RuntimeError(f"[Liate Graph Error]: Edge source node '{edge.get('from')}' does not exist in Graph.nodes.")
            if edge.get("to") and edge["to"] != END and edge["to"] not in nodes:
                raise RuntimeError(f"[Liate Graph Error]: Edge target node '{edge['to']}' does not exist in Graph.nodes.")
            if edge.get("defaultTarget") and edge["defaultTarget"] != END and edge["defaultTarget"] not in nodes:
                raise RuntimeError(f"[Liate Graph Error]: Edge defaultTarget '{edge['defaultTarget']}' does not exist in Graph.nodes.")
            for rkey, rtarget in (edge.get("routes") or {}).items():
                if rtarget != END and rtarget not in nodes:
                    raise RuntimeError(f"[Liate Graph Error]: Edge route '{rkey}' -> '{rtarget}' does not exist in Graph.nodes.")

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
            "modelUsed": opts.get("model", ctx.get("model", "graph")),
        }
        visited_nodes: List[str] = []
        current_node: str = entry
        visit_idx = 0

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
                    entries = sorted(
                        existing.get("stepOutputs", {}).values(),
                        key=lambda rec: int((rec.get("data") or {}).get("visitIndex", 0)),
                    )
                    for rec in entries:
                        rdata = rec.get("data") or {}
                        nid = rdata.get("nodeId") or rec["stepId"]
                        raw_data = rdata.get("rawData")
                        state["nodes"][nid] = {"text": rec["output"], "data": raw_data}
                        state["steps"][nid] = {"text": rec["output"], "data": raw_data}
                        state["prev"] = rec["output"]
                        if isinstance(rdata.get("sharedState"), dict):
                            state["sharedState"].update(rdata["sharedState"])
                        visited_nodes.append(nid)
                        state["agentSteps"].append({
                            "step": len(state["agentSteps"]) + 1,
                            "thought": f"Graph node '{nid}' [restored visit {visit_idx + 1}]",
                            "output": rec["output"],
                        })
                        visit_idx += 1
                        current_node = rdata.get("nextNode") or END
                elif opts.get("resumeOnly"):
                    raise RuntimeError(f"[Liate Durable Error]: Graph run '{rid}' not found in DurableRunStore.")
            elif opts.get("resumeOnly"):
                raise RuntimeError("[Liate Durable Error]: Cannot resume Graph without a runId.")
            if run_record is None:
                run_record = store.create_run(ctx.get("agentName", "agent"), state["input"], rid)
        elif opts.get("resumeOnly"):
            raise RuntimeError("[Liate Durable Error]: Cannot resume Graph without a durable store.")

        try:
            while current_node and current_node != END:
                if visit_idx >= max_iter:
                    raise RuntimeError(
                        f"[Liate Graph Error]: Graph exceeded maxIterations ({max_iter}) at node '{current_node}'."
                    )
                if current_node not in nodes:
                    raise RuntimeError(f"[Liate Graph Error]: Target node '{current_node}' does not exist in Graph.nodes.")
                node_spec = _normalize_runtime_step(nodes[current_node])
                retries = max(0, int(node_spec.get("retries") or 0))
                result = with_retries(
                    retries,
                    lambda ns=node_spec, cn=current_node: execute_step_spec(ns, cn, state, ctx, opts),
                )
                state["nodes"][current_node] = result
                state["steps"][current_node] = result
                state["prev"] = result["text"]
                visited_nodes.append(current_node)
                state["agentSteps"].append({
                    "step": len(state["agentSteps"]) + 1,
                    "thought": f"Graph node '{current_node}' [visit {visit_idx + 1}]",
                    "output": result["text"],
                })
                next_node = GraphRunner._resolve_next(current_node, edges, state)
                if store is not None and run_record is not None:
                    visit_key = f"{visit_idx:04d}_{current_node}"
                    store.save_step_result(
                        run_record["runId"],
                        visit_idx,
                        {
                            "stepId": visit_key,
                            "type": "graph_node",
                            "output": result["text"],
                            "data": {
                                "nodeId": current_node,
                                "visitIndex": visit_idx,
                                "nextNode": next_node,
                                "rawData": result.get("data"),
                                "sharedState": dict(state["sharedState"]),
                            },
                            "completedAt": _utc_now(),
                        },
                        dict(state["sharedState"]),
                    )
                current_node = next_node
                visit_idx += 1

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
                "nodeOutputs": state["nodes"],
                "visitedNodes": visited_nodes,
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
