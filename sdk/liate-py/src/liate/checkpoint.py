"""
LIATE Python Checkpoint & Durable Run Stores
1:1 parity with TypeScript CheckpointStore (.json) and DurableRunStore (sqlite3).
"""
from typing import Any, Dict, List, Optional, Union
from datetime import datetime, timezone
import json
import os
import sqlite3
import sys
import uuid

from .fs import ensure_dir, read_json_safe, resolve_liate_file, resolve_liate_subdir, write_json_atomic


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def is_test_environment() -> bool:
    if os.environ.get("NODE_ENV") == "test" or os.environ.get("PYTEST_CURRENT_TEST"):
        return True
    prog = os.path.basename(sys.argv[0] or "")
    return "pytest" in prog or "unittest" in prog


def resolve_checkpoint_dir(durable_target: Optional[Union[str, bool]] = None) -> Optional[str]:
    if not durable_target:
        return None
    if durable_target is True:
        return resolve_liate_subdir("checkpoints")
    cleaned = str(durable_target).strip()
    if cleaned.startswith("sqlite://"):
        cleaned = cleaned[len("sqlite://"):]
    if not cleaned:
        return resolve_liate_subdir("checkpoints")
    if cleaned == ":memory:":
        return None
    if cleaned in (".liate/durable.db", ".liate\\durable.db"):
        return resolve_liate_subdir("checkpoints")
    db_path = cleaned if os.path.isabs(cleaned) else os.path.abspath(os.path.join(os.getcwd(), cleaned))
    return os.path.join(os.path.dirname(db_path), "checkpoints")


def resolve_default_checkpoint_dir() -> Optional[str]:
    env_dir = (os.environ.get("LIATE_CHECKPOINT_DIR") or "").strip()
    if env_dir:
        return None if env_dir == ":memory:" else os.path.abspath(os.path.join(os.getcwd(), env_dir))
    return None if is_test_environment() else resolve_liate_subdir("checkpoints")


class CheckpointStore:
    """
    Layer [A] Durable HITL Checkpoint Store.
    Persists snapshots in memory and optionally as JSON files on disk.
    """
    _memory_map: Dict[str, Dict[str, Any]] = {}

    def __init__(self, dir_path: Optional[str] = None):
        self.dir_path = (
            os.path.abspath(os.path.join(os.getcwd(), dir_path))
            if dir_path
            else None
        )

    def create_id(self) -> str:
        return f"chk_{uuid.uuid4()}"

    def save(self, snapshot: Dict[str, Any]) -> Dict[str, Any]:
        updated = dict(snapshot)
        updated["updatedAt"] = _utc_now()
        cid = updated["checkpointId"]
        CheckpointStore._memory_map[cid] = updated

        if self.dir_path:
            file_path = os.path.join(self.dir_path, f"{cid}.json")
            write_json_atomic(file_path, updated, pretty=True)
        return updated

    def get(self, checkpoint_id: str) -> Optional[Dict[str, Any]]:
        if self.dir_path:
            file_path = os.path.join(self.dir_path, f"{checkpoint_id}.json")
            parsed = read_json_safe(file_path)
            if parsed is not None:
                CheckpointStore._memory_map[checkpoint_id] = parsed
                return parsed
            return None
        return CheckpointStore._memory_map.get(checkpoint_id)

    def list(self) -> List[Dict[str, Any]]:
        if self.dir_path and os.path.isdir(self.dir_path):
            items: List[Dict[str, Any]] = []
            for fname in os.listdir(self.dir_path):
                if fname.endswith(".json"):
                    loaded = self.get(fname[:-5])
                    if loaded:
                        items.append(loaded)
            return items
        return list(CheckpointStore._memory_map.values())

    def delete(self, checkpoint_id: str) -> None:
        CheckpointStore._memory_map.pop(checkpoint_id, None)
        if self.dir_path:
            file_path = os.path.join(self.dir_path, f"{checkpoint_id}.json")
            if os.path.exists(file_path):
                os.remove(file_path)


default_checkpoint_store = CheckpointStore(resolve_default_checkpoint_dir())


class DurableRunStore:
    """
    Layer [A] + [I] Durable Execution Store backed by Python stdlib sqlite3.
    Uses the same `liate_workflow_runs` schema as the OpenLiate TypeScript runtime.
    """
    def __init__(self, target: Union[str, bool] = ".liate/durable.db"):
        raw = target.strip() if isinstance(target, str) and target.strip() else ".liate/durable.db"
        if raw.startswith("sqlite://"):
            raw = raw[len("sqlite://"):]
        if raw == ":memory:":
            self.db_path = ":memory:"
        elif raw in (".liate/durable.db", ".liate\\durable.db"):
            self.db_path = resolve_liate_file("durable.db")
        else:
            self.db_path = raw if os.path.isabs(raw) else os.path.abspath(os.path.join(os.getcwd(), raw))
        self._conn: Optional[sqlite3.Connection] = None

    def _get_conn(self) -> sqlite3.Connection:
        if self._conn is not None:
            return self._conn
        if self.db_path != ":memory:":
            parent = os.path.dirname(self.db_path)
            if parent:
                ensure_dir(parent)
        conn = sqlite3.connect(self.db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS liate_workflow_runs (
                run_id TEXT PRIMARY KEY,
                agent_name TEXT NOT NULL,
                status TEXT NOT NULL,
                input TEXT NOT NULL,
                current_step_index INTEGER NOT NULL DEFAULT 0,
                step_outputs TEXT NOT NULL DEFAULT '{}',
                shared_state TEXT NOT NULL DEFAULT '{}',
                final_output TEXT,
                error TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(liate_workflow_runs)").fetchall()]
        if "shared_state" not in cols:
            conn.execute("ALTER TABLE liate_workflow_runs ADD COLUMN shared_state TEXT NOT NULL DEFAULT '{}'")
        conn.commit()
        self._conn = conn
        return conn

    def create_run_id(self) -> str:
        return f"run_{uuid.uuid4()}"

    @staticmethod
    def _map_row(row: sqlite3.Row) -> Dict[str, Any]:
        return {
            "runId": row["run_id"],
            "agentName": row["agent_name"],
            "status": row["status"],
            "input": row["input"],
            "currentStepIndex": int(row["current_step_index"] or 0),
            "stepOutputs": json.loads(row["step_outputs"] or "{}"),
            "sharedState": json.loads(row["shared_state"] or "{}"),
            "finalOutput": row["final_output"],
            "error": row["error"],
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
        }

    def create_run(self, agent_name: str, input_text: str, run_id: Optional[str] = None) -> Dict[str, Any]:
        conn = self._get_conn()
        rid = run_id or self.create_run_id()
        now = _utc_now()
        conn.execute(
            """
            INSERT INTO liate_workflow_runs
            (run_id, agent_name, status, input, current_step_index, step_outputs, shared_state, created_at, updated_at)
            VALUES (?, ?, 'running', ?, 0, '{}', '{}', ?, ?)
            ON CONFLICT(run_id) DO UPDATE SET
                status = 'running',
                updated_at = excluded.updated_at
            """,
            (rid, agent_name, input_text, now, now),
        )
        conn.commit()
        return self.get_run(rid)  # type: ignore[return-value]

    def get_run(self, run_id: str) -> Optional[Dict[str, Any]]:
        conn = self._get_conn()
        row = conn.execute("SELECT * FROM liate_workflow_runs WHERE run_id = ?", (run_id,)).fetchone()
        return self._map_row(row) if row else None

    def save_step_result(
        self,
        run_id: str,
        step_index: int,
        record: Dict[str, Any],
        shared_state: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        conn = self._get_conn()
        existing = self.get_run(run_id)
        if not existing:
            raise RuntimeError(f"[Liate Durable Error]: Run '{run_id}' not found.")
        updated_outputs = dict(existing["stepOutputs"])
        updated_outputs[record["stepId"]] = record
        next_shared = shared_state if shared_state is not None else existing.get("sharedState", {})
        now = _utc_now()
        conn.execute(
            """
            UPDATE liate_workflow_runs
            SET current_step_index = ?, step_outputs = ?, shared_state = ?, updated_at = ?
            WHERE run_id = ?
            """,
            (step_index + 1, json.dumps(updated_outputs), json.dumps(next_shared), now, run_id),
        )
        conn.commit()
        return self.get_run(run_id)  # type: ignore[return-value]

    def update_run_status(
        self,
        run_id: str,
        status: str,
        final_output: Optional[str] = None,
        error: Optional[str] = None,
        shared_state: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        conn = self._get_conn()
        existing = self.get_run(run_id)
        if not existing:
            raise RuntimeError(f"[Liate Durable Error]: Run '{run_id}' not found.")
        now = _utc_now()
        next_shared = shared_state if shared_state is not None else existing.get("sharedState", {})
        conn.execute(
            """
            UPDATE liate_workflow_runs
            SET status = ?, final_output = ?, error = ?, shared_state = ?, updated_at = ?
            WHERE run_id = ?
            """,
            (
                status,
                final_output if final_output is not None else existing.get("finalOutput"),
                error,
                json.dumps(next_shared),
                now,
                run_id,
            ),
        )
        conn.commit()
        return self.get_run(run_id)  # type: ignore[return-value]

    def close(self) -> None:
        if self._conn is not None:
            self._conn.close()
            self._conn = None
