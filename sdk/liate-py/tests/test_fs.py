import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../src")))

from liate import (
    AgentLogger,
    CheckpointStore,
    builtin_fs_tool,
    liate,
    resolve_liate_file,
    resolve_liate_root,
    resolve_liate_subdir,
    resolve_safe_path,
    write_file_atomic,
    write_json_atomic,
)
from liate.fs import assert_sandbox_path_allowed, is_sensitive_file_path, read_json_safe, sanitize_file_slug


class TestPythonSystemFs(unittest.TestCase):
    def test_liate_root_override_and_safe_path_guards(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            prev_home = os.environ.get("LIATE_HOME")
            try:
                self.assertEqual(resolve_liate_root(tmpdir), os.path.abspath(os.path.join(tmpdir, ".liate")))
                self.assertEqual(resolve_liate_subdir("logs", tmpdir), os.path.abspath(os.path.join(tmpdir, ".liate", "logs")))
                self.assertEqual(resolve_liate_file("durable.db", tmpdir), os.path.abspath(os.path.join(tmpdir, ".liate", "durable.db")))

                custom_home = os.path.join(tmpdir, "custom-home")
                os.environ["LIATE_HOME"] = custom_home
                self.assertEqual(resolve_liate_root(tmpdir), os.path.abspath(custom_home))
                self.assertEqual(resolve_liate_subdir("checkpoints", tmpdir), os.path.abspath(os.path.join(custom_home, "checkpoints")))
            finally:
                if prev_home is None:
                    os.environ.pop("LIATE_HOME", None)
                else:
                    os.environ["LIATE_HOME"] = prev_home

            self.assertEqual(sanitize_file_slug("py agent / test!!"), "py-agent-test")
            with self.assertRaises(PermissionError):
                resolve_safe_path("../escape.txt", tmpdir)
            with self.assertRaises(PermissionError):
                resolve_safe_path("D:\\outside\\secret.txt", "C:\\workspace")

            self.assertTrue(is_sensitive_file_path(os.path.join(tmpdir, ".env")))
            self.assertTrue(is_sensitive_file_path(os.path.join(tmpdir, ".liate", "mcp.json")))
            self.assertFalse(is_sensitive_file_path(os.path.join(tmpdir, "src", "main.py")))

    def test_atomic_writes_and_builtin_fs_tool(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            prev_cwd = os.getcwd()
            os.chdir(tmpdir)
            try:
                write_file_atomic(os.path.join(tmpdir, ".env"), "API_KEY=hidden\n")
                write_file_atomic(os.path.join(tmpdir, "src", "app.py"), "def greet():\n    return 'namaste'\n")
                write_json_atomic(os.path.join(tmpdir, "meta.json"), {"version": "0.5.0"})
                self.assertEqual(read_json_safe(os.path.join(tmpdir, "meta.json")), {"version": "0.5.0"})

                listed = json.loads(builtin_fs_tool["execute"]({"action": "list", "path": "src"}))
                self.assertEqual([e["path"] for e in listed["entries"]], ["src/app.py"])

                read_res = json.loads(builtin_fs_tool["execute"]({"action": "read", "path": "src/app.py", "startLine": 2, "endLine": 2}))
                self.assertEqual(read_res["content"], "    return 'namaste'")

                search_res = json.loads(builtin_fs_tool["execute"]({"action": "search", "path": ".", "query": "namaste"}))
                self.assertEqual(search_res["count"], 1)
                self.assertEqual(search_res["matches"][0]["path"], "src/app.py")

                with self.assertRaises(PermissionError):
                    builtin_fs_tool["execute"]({"action": "read", "path": ".env"})
                with self.assertRaises(PermissionError):
                    builtin_fs_tool["execute"]({"action": "write", "path": "src/new.py", "content": "x = 1"})

                assert_sandbox_path_allowed("docs/readme.md", mode="write", sandbox={"allowedPaths": ["docs"], "readOnlyFs": False})
                write_res = json.loads(
                    builtin_fs_tool["execute"](
                        {"action": "write", "path": "docs/out.txt", "content": "verified"},
                        {"sandbox": {"allowedPaths": ["docs"], "readOnlyFs": False}},
                    )
                )
                self.assertTrue(write_res["ok"])

                store = CheckpointStore(os.path.join(tmpdir, "checkpoints"))
                cid = store.create_id()
                store.save({"checkpointId": cid, "agentName": "py-fs", "status": "paused", "pendingToolCalls": []})
                self.assertEqual(store.get(cid)["agentName"], "py-fs")

                logger = AgentLogger(os.path.join(tmpdir, "logs"))
                logger.info("py-fs", "fs.ok", {"ok": True})
                self.assertEqual(len(logger.query(agent_name="py-fs")), 1)
            finally:
                os.chdir(prev_cwd)

    def test_python_builtin_fs_resolution_on_liate_class(self):
        class PyBuiltinFsAgent(liate):
            llm = "sarvam/sarvam-105b"
            agent = {"name": "py-builtin-fs"}
            tools = ["builtin:fs"]

        ag = PyBuiltinFsAgent()
        from liate.om import _extract_local_tools
        extracted = _extract_local_tools(ag.tools)
        self.assertIn("fs", extracted)


if __name__ == "__main__":
    unittest.main()
