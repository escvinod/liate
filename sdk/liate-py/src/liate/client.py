"""
OpenLiate Python Client
Connects to OpenLiate Orchestration Module (OM) via standard Agent Protocol Interface / Liate API /run protocol.
"""
from dataclasses import dataclass, field
from typing import Any, Dict, Iterator, List, Optional
import json
import urllib.request
import urllib.error
import urllib.parse
import time
import os

from .version import get_user_agent


@dataclass
class AgentRunResult:
    """
    Standard OpenLiate execution response object.
    """
    response: str
    steps: List[Dict[str, Any]] = field(default_factory=list)
    execution_time_ms: float = 0.0
    session_id: Optional[str] = None
    agent: Optional[str] = None
    data: Any = None
    finish_reason: str = "stop"
    checkpoint_id: Optional[str] = None
    pending_approval: Optional[Dict[str, Any]] = None
    run_id: Optional[str] = None
    plan: Optional[Dict[str, Any]] = None
    raw: Dict[str, Any] = field(default_factory=dict)

    @property
    def text(self) -> str:
        return self.response

    def __str__(self) -> str:
        return self.response

class LiateApiClient:
    """
    HTTP client for communicating with OpenLiate Liate API endpoint (Agent Protocol Interface).
    Supports both standard library urllib (zero dependencies) and httpx (async).
    """
    def __init__(self, endpoint: str = "http://localhost:7071"):
        self.endpoint = endpoint.rstrip("/")

    def _extract_keys(self, module: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        keys: Dict[str, Any] = {}
        raw_mod = module or {}
        raw_e = raw_mod.get("E") or raw_mod.get("Environment") or raw_mod.get("environment") or {}
        if isinstance(raw_e, dict):
            for k, v in raw_e.items():
                if k == "logs" and not isinstance(v, str):
                    continue
                if isinstance(v, str) and v.startswith("$"):
                    keys[k] = os.environ.get(v[1:], "")
                else:
                    keys[k] = v
        return keys

    def _build_payload(
        self,
        module: Dict[str, Any],
        prompt: str,
        session_id: Optional[str] = None,
        options: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "module": module,
            "prompt": prompt,
            "keys": self._extract_keys(module),
        }
        if session_id:
            payload["sessionId"] = session_id
        if options:
            payload["options"] = options
        return payload

    def _post_json(self, path: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        url = f"{self.endpoint}{path}"
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=data,
            headers={
                "Content-Type": "application/json",
                "User-Agent": get_user_agent("api-client"),
            }
        )

        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8")
            try:
                err_json = json.loads(err_body)
                err_msg = err_json.get("error", err_body)
            except Exception:
                err_msg = err_body
            raise RuntimeError(f"[OpenLiate API Error HTTP {e.code}]: {err_msg}") from e
        except urllib.error.URLError as e:
            raise ConnectionError(
                f"[OpenLiate Connection Error]: Unable to reach Liate API engine at {self.endpoint} ({e.reason}). "
                f"Ensure the OpenLiate engine is running (e.g. `liate serve` or deployed URL)."
            ) from e

    def _to_result(
        self,
        body: Dict[str, Any],
        module: Optional[Dict[str, Any]] = None,
        session_id: Optional[str] = None,
        duration_ms: float = 0.0,
    ) -> AgentRunResult:
        raw_mod = module or {}
        raw_a = raw_mod.get("A") or raw_mod.get("Agent") or raw_mod.get("agent")
        fallback_name = raw_a.get("name", "agent") if isinstance(raw_a, dict) else (str(raw_a) if raw_a else "agent")
        return AgentRunResult(
            response=body.get("text", body.get("response", body.get("output", ""))),
            steps=body.get("steps", []),
            execution_time_ms=body.get("durationMs", body.get("latencyMs", body.get("executionTimeMs", duration_ms))),
            session_id=body.get("sessionId", session_id),
            agent=body.get("agent", fallback_name),
            data=body.get("data"),
            finish_reason=body.get("finishReason", "stop"),
            checkpoint_id=body.get("checkpointId"),
            pending_approval=body.get("pendingApproval"),
            run_id=body.get("runId"),
            plan=body.get("plan"),
            raw=body,
        )

    def run(
        self,
        module: Dict[str, Any],
        prompt: str,
        session_id: Optional[str] = None,
        options: Optional[Dict[str, Any]] = None,
    ) -> AgentRunResult:
        """
        Synchronous run via standard urllib.
        """
        start_time = time.time()
        body = self._post_json("/run", self._build_payload(module, prompt, session_id, options))
        return self._to_result(body, module, session_id, (time.time() - start_time) * 1000.0)

    def resume(
        self,
        checkpoint_id: str,
        approved: bool = True,
        reason: Optional[str] = None,
        updated_args: Optional[Dict[str, Any]] = None,
        module: Optional[Dict[str, Any]] = None,
        options: Optional[Dict[str, Any]] = None,
    ) -> AgentRunResult:
        """Resumes a paused HITL checkpoint via POST /resume."""
        start_time = time.time()
        payload: Dict[str, Any] = {
            "checkpointId": checkpoint_id,
            "approved": bool(approved),
        }
        if reason is not None:
            payload["reason"] = reason
        if updated_args is not None:
            payload["updatedArgs"] = updated_args
        if module is not None:
            payload["spec"] = module
            payload["keys"] = self._extract_keys(module)
        if options is not None:
            payload["options"] = options
        body = self._post_json("/resume", payload)
        return self._to_result(body, module, None, (time.time() - start_time) * 1000.0)

    def resume_workflow(
        self,
        run_id: str,
        module: Optional[Dict[str, Any]] = None,
        options: Optional[Dict[str, Any]] = None,
    ) -> AgentRunResult:
        """Resumes a durable SQLite workflow via POST /workflow/resume."""
        start_time = time.time()
        payload: Dict[str, Any] = {"runId": run_id}
        if module is not None:
            payload["spec"] = module
            payload["keys"] = self._extract_keys(module)
        if options is not None:
            payload["options"] = options
        body = self._post_json("/workflow/resume", payload)
        return self._to_result(body, module, None, (time.time() - start_time) * 1000.0)

    def resume_dag(
        self,
        run_id: str,
        module: Optional[Dict[str, Any]] = None,
        options: Optional[Dict[str, Any]] = None,
    ) -> AgentRunResult:
        """Resumes a durable SQLite DAG execution via POST /dag/resume."""
        start_time = time.time()
        payload: Dict[str, Any] = {"runId": run_id}
        if module is not None:
            payload["spec"] = module
            payload["keys"] = self._extract_keys(module)
        if options is not None:
            payload["options"] = options
        body = self._post_json("/dag/resume", payload)
        return self._to_result(body, module, None, (time.time() - start_time) * 1000.0)

    def resume_graph(
        self,
        run_id: str,
        module: Optional[Dict[str, Any]] = None,
        options: Optional[Dict[str, Any]] = None,
    ) -> AgentRunResult:
        """Resumes a durable SQLite state graph via POST /graph/resume."""
        start_time = time.time()
        payload: Dict[str, Any] = {"runId": run_id}
        if module is not None:
            payload["spec"] = module
            payload["keys"] = self._extract_keys(module)
        if options is not None:
            payload["options"] = options
        body = self._post_json("/graph/resume", payload)
        return self._to_result(body, module, None, (time.time() - start_time) * 1000.0)

    def plan(
        self,
        module: Dict[str, Any],
        goal: str,
        options: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Generates an inspectable Plan via POST /plan."""
        payload: Dict[str, Any] = {
            "module": module,
            "input": goal,
            "keys": self._extract_keys(module),
        }
        if options is not None:
            payload["options"] = options
        body = self._post_json("/plan", payload)
        return body.get("plan", body)

    def stream(self, module: Dict[str, Any], prompt: str, session_id: Optional[str] = None) -> Iterator[Dict[str, Any]]:
        """
        Streams live SSE events (start, token, step, message, done) from /stream.
        """
        url = f"{self.endpoint}/stream"
        data = json.dumps(self._build_payload(module, prompt, session_id)).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=data,
            headers={
                "Content-Type": "application/json",
                "Accept": "text/event-stream"
            }
        )
        current_event = "message"
        with urllib.request.urlopen(req, timeout=120) as resp:
            for raw_line in resp:
                line = raw_line.decode("utf-8", errors="ignore").rstrip("\r\n")
                if not line:
                    current_event = "message"
                    continue
                if line.startswith("event:"):
                    current_event = line[6:].strip()
                elif line.startswith("data:"):
                    data_str = line[5:].strip()
                    try:
                        parsed = json.loads(data_str)
                    except Exception:
                        parsed = {"raw": data_str}
                    yield {"event": current_event, "data": parsed}

    async def arun(self, module: Dict[str, Any], prompt: str, session_id: Optional[str] = None) -> AgentRunResult:
        """
        Asynchronous run via httpx.
        """
        try:
            import httpx
        except ImportError:
            raise ImportError(
                "httpx is required for asynchronous arun(). Install with: pip install httpx"
            )

        url = f"{self.endpoint}/run"
        payload = {
            "module": module,
            "prompt": prompt
        }
        if session_id:
            payload["sessionId"] = session_id

        start_time = time.time()
        async with httpx.AsyncClient(timeout=120.0) as client:
            try:
                resp = await client.post(url, json=payload)
                resp.raise_for_status()
                body = resp.json()
            except httpx.HTTPStatusError as e:
                raise RuntimeError(f"[OpenLiate API Error HTTP {e.response.status_code}]: {e.response.text}") from e
            except httpx.RequestError as e:
                raise ConnectionError(
                    f"[OpenLiate Connection Error]: Unable to reach Liate API engine at {self.endpoint}. "
                    f"Ensure OpenLiate is running (`openliate serve` or cloud endpoint)."
                ) from e

        duration_ms = (time.time() - start_time) * 1000.0
        return self._to_result(body, module, session_id, duration_ms)

    def _get_json(self, path: str, params: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
        clean_params = {k: v for k, v in (params or {}).items() if v}
        query_str = urllib.parse.urlencode(clean_params)
        url = f"{self.endpoint}{path}" + (f"?{query_str}" if query_str else "")
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8")
            try:
                err_json = json.loads(err_body)
                err_msg = err_json.get("error", err_body)
            except Exception:
                err_msg = err_body
            raise RuntimeError(f"[OpenLiate API Error HTTP {e.code}]: {err_msg}") from e
        except urllib.error.URLError as e:
            raise ConnectionError(
                f"[OpenLiate Connection Error]: Unable to reach Liate API engine at {self.endpoint} ({e.reason})."
            ) from e

    def logs(
        self,
        agent_name: Optional[str] = None,
        run_id: Optional[str] = None,
        level: Optional[str] = None,
        min_level: Optional[str] = None,
        event: Optional[str] = None,
        limit: Optional[int] = None,
        directory: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Queries structured Layer [E] agent logs from GET /logs."""
        params: Dict[str, str] = {}
        if agent_name:
            params["agent"] = agent_name
        if run_id:
            params["runId"] = run_id
        if level:
            params["level"] = level
        if min_level:
            params["minLevel"] = min_level
        if event:
            params["event"] = event
        if limit is not None:
            params["limit"] = str(limit)
        if directory:
            params["dir"] = directory
        return self._get_json("/logs", params)

    def checkpoints(
        self,
        status: Optional[str] = None,
        agent_name: Optional[str] = None,
        directory: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Lists redacted HITL checkpoints from GET /checkpoints."""
        params: Dict[str, str] = {}
        if status:
            params["status"] = status
        if agent_name:
            params["agent"] = agent_name
        if directory:
            params["dir"] = directory
        return self._get_json("/checkpoints", params)

    def flows_data(self, path: Optional[str] = None) -> Dict[str, Any]:
        """Inspects active agent Layer [A] topologies and durable runs via GET /flows/data."""
        params: Dict[str, str] = {"path": path} if path else {}
        return self._get_json("/flows/data", params)

    def evals_run(
        self,
        module: Optional[Dict[str, Any]],
        cases: List[Dict[str, Any]],
        suite_name: Optional[str] = None,
        concurrency: int = 1,
        min_pass_rate: float = 1.0,
    ) -> Dict[str, Any]:
        """Executes an evaluation dataset against OpenLiate POST /evals/run."""
        payload: Dict[str, Any] = {
            "cases": cases,
            "concurrency": concurrency,
            "minPassRate": min_pass_rate,
        }
        if suite_name:
            payload["suiteName"] = suite_name
        if module is not None:
            payload["module"] = module
            payload["keys"] = self._extract_keys(module)
        return self._post_json("/evals/run", payload)

