import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../src")))

from liate import AgentLogger, CheckpointStore, DAG, DurableRunStore, END, Graph, Plan, Step, Workflow, liate, list_logged_agents


class TestPythonOrchestrationParity(unittest.TestCase):
    def test_oop_step_subclass_workflow_parallel_and_json_sanitization(self):
        class NormalizeStep(Step):
            id = "clean"

            def run(self, ctx):
                return {"text": ctx["input"].strip().upper(), "data": {"score": 9}, "state": {"ok": True}}

        wf = (
            Workflow()
            .add(NormalizeStep())
            .parallel(
                "fan",
                [
                    Step.branch("b1", "{{prev}} == PYTHON", {"true": [Step.fn("f1", lambda ctx: f"A:{ctx['prev']}")]}),
                    Step.fn("b2", lambda ctx: f"B:{ctx['prev']}"),
                ],
            )
            .fn("join", lambda ctx: f"{ctx['steps']['b1']['text']}|{ctx['steps']['b2']['text']}|{ctx['state']['ok']}")
        )

        class PyWorkflowAgent(liate):
            L = "sarvam/sarvam-105b"
            A = {"name": "py-wf-agent", "workflow": wf}
            T = [{"name": "local_calc", "execute": lambda args: str(int(args["x"]) * 2)}]

        agent = PyWorkflowAgent()
        res = agent.run("  python  ")
        self.assertEqual(res.text, "A:PYTHON|B:PYTHON|True")

        # Exporting module to JSON strips non-serializable Python callables cleanly
        module = agent.to_module()
        dumped = json.dumps(module)
        self.assertIn("py-wf-agent", dumped)

    def test_cyclic_graph_and_sqlite_durable_resume(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = os.path.join(tmpdir, "py-durable.db")
            draft_calls = {"count": 0, "crashed": False}

            def draft_fn(ctx):
                draft_calls["count"] += 1
                if draft_calls["count"] == 2 and not draft_calls["crashed"]:
                    draft_calls["crashed"] = True
                    raise RuntimeError("Simulated mid-graph crash")
                n = int(ctx["state"].get("attempts", 0)) + 1
                return {"text": f"v{n}", "state": {"attempts": n}}

            g = (
                Graph("draft", max_iterations=10)
                .node("draft", Step.fn("draft", draft_fn))
                .node("review", Step.fn("review", lambda ctx: "APPROVED" if ctx["state"]["attempts"] >= 3 else "RETRY"))
                .node("finalize", Step.fn("finalize", lambda ctx: f"FINAL:{ctx['nodes']['draft']['text']}"))
                .edge("draft", "review")
                .conditional_edge("review", lambda ctx: "APPROVED" in ctx["prev"], {"true": "finalize", "false": "draft"})
                .edge("finalize", END)
            )

            class PyCyclicAgent(liate):
                L = "sarvam/sarvam-105b"
                A = {"name": "py-cyclic", "durable": db_path, "graph": g}

            a1 = PyCyclicAgent()
            try:
                with self.assertRaises(RuntimeError):
                    a1.run_graph("spec", {"durable": True, "runId": "py_graph_1"})
            finally:
                a1.close()

            a2 = PyCyclicAgent()
            try:
                resumed = a2.resume_graph("py_graph_1")
            finally:
                a2.close()

            self.assertEqual(resumed.text, "FINAL:v3")
            self.assertEqual(resumed.raw["visitedNodes"], ["draft", "review", "draft", "review", "draft", "review", "finalize"])
            self.assertEqual(draft_calls["count"], 4)

            # Verify chained conditional_edge omits defaultTarget when unset
            chained = (
                Graph("router")
                .node("router", Step.fn("router", lambda ctx: ctx["input"]))
                .node("a", Step.fn("a", lambda _: "A"))
                .node("b", Step.fn("b", lambda _: "B"))
                .node("fallback", Step.fn("fallback", lambda _: "F"))
                .conditional_edge("router", "{{prev}} contains alpha", {"true": "a"})
                .conditional_edge("router", "{{prev}} contains beta", {"true": "b"})
                .edge("router", "fallback")
            )
            r_agent = type("Router", (liate,), {"L": "sarvam/sarvam-105b", "A": {"name": "router", "graph": chained}})()
            self.assertEqual(r_agent.run("beta item").text, "B")
            self.assertEqual(r_agent.run("gamma item").text, "F")

    def test_disk_hitl_plan_checkpoint_and_replan_recovery(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = os.path.join(tmpdir, "plan.db")
            seen_prompts = []

            class PyPlannerAgent(liate):
                L = "sarvam/sarvam-105b"
                A = {
                    "name": "py-planner",
                    "durable": db_path,
                    "plan": Plan(
                        "Calculate 15 * 8 cleanly",
                        [
                            Step.tool("broken", "flaky_calc", {"q": "{{input}}"}),
                        ],
                        Plan.auto(max_plan_steps=3, replan_on_failure=True, max_replans=1, require_approval=True),
                    ),
                }
                T = [
                    {
                        "name": "flaky_calc",
                        "execute": lambda _: (_ for _ in ()).throw(RuntimeError("upstream timeout")),
                    },
                    {"name": "safe_math", "execute": lambda args: str(eval(args["expr"]))},
                ]

            def mock_planner(_goal, failure=None):
                self.assertIsNotNone(failure)
                return Plan(
                    "Recover",
                    [
                        Step.tool("rec_1", "safe_math", {"expr": "15 * 8"}),
                        Step.agent("rec_2", "Report final answer clearly."),
                    ],
                )

            def mock_llm(prompt, _opts):
                seen_prompts.append(prompt)
                return {"text": f"GOT:{prompt.splitlines()[-1]}"}

            p1 = PyPlannerAgent()
            paused = p1.run("Calculate 15 * 8 cleanly")
            p1.close()
            self.assertEqual(paused.finish_reason, "paused_for_approval")
            self.assertIsNotNone(paused.checkpoint_id)

            p2 = PyPlannerAgent()
            resumed = p2.resume(
                paused.checkpoint_id,
                approved=True,
                options={"planner_fn": mock_planner, "llm_runner": mock_llm},
            )
            p2.close()

            self.assertEqual(resumed.finish_reason, "stop")
            self.assertEqual(resumed.raw["replansUsed"], 1)
            self.assertEqual(resumed.text, "GOT:120")
            self.assertIn("[Previous Step Output]:\n120", seen_prompts[0])

    def test_python_dag_waves_cycle_rejection_and_sqlite_resume(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = os.path.join(tmpdir, "py-dag.db")
            seen_calls = []
            crash_once = {"flag": True}

            def merge_fn(ctx):
                seen_calls.append("merge")
                if crash_once["flag"]:
                    crash_once["flag"] = False
                    raise RuntimeError("Simulated DAG merge crash")
                return f"{ctx['nodes']['a']['text']}&{ctx['nodes']['b']['text']}|{ctx['state']['root']}"

            dag = (
                DAG(max_concurrency=2)
                .node("root", Step.fn("root", lambda ctx: (seen_calls.append("root"), {"text": ctx["input"].upper(), "state": {"root": "r1"}})[1]))
                .node("a", Step.fn("a", lambda ctx: (seen_calls.append("a"), f"A({ctx['nodes']['root']['text']})")[1]), depends_on="root")
                .node("b", Step.fn("b", lambda ctx: (seen_calls.append("b"), f"B({ctx['nodes']['root']['text']})")[1]), depends_on="root")
                .node("skip_me", Step.fn("skip_me", lambda _: (seen_calls.append("skip_me"), "BAD")[1]), depends_on="root", when="{{nodes.root.text}} == NOPE")
                .node("merge", Step.fn("merge", merge_fn))
                .edge(["a", "b", "skip_me"], "merge")
            )
            self.assertEqual(dag.get_waves(), [["root"], ["a", "b", "skip_me"], ["merge"]])

            class PyDagAgent(liate):
                L = "sarvam/sarvam-105b"
                A = {"name": "py-dag-agent", "durable": db_path, "dag": dag}

            d1 = PyDagAgent()
            try:
                with self.assertRaises(RuntimeError):
                    d1.run_dag("go", {"durable": True, "runId": "py_dag_1"})
            finally:
                d1.close()

            d2 = PyDagAgent()
            try:
                resumed = d2.resume_dag("py_dag_1")
            finally:
                d2.close()

            self.assertEqual(resumed.text, "A(GO)&B(GO)|r1")
            self.assertIn("skip_me", resumed.raw["skippedNodes"])
            self.assertEqual(seen_calls.count("root"), 1)
            self.assertEqual(seen_calls.count("a"), 1)
            self.assertEqual(seen_calls.count("b"), 1)
            self.assertEqual(seen_calls.count("skip_me"), 0)
            self.assertEqual(seen_calls.count("merge"), 2)

            bad = DAG().node("x", Step.fn("x", lambda _: "1")).node("y", Step.fn("y", lambda _: "2")).edge("x", "y").edge("y", "x")
            with self.assertRaises(RuntimeError) as err:
                bad.validate()
            self.assertIn("Cycle detected", str(err.exception))

    def test_python_lowercase_layers(self):
        class LowerPyDagAgent(liate):
            llm = "sarvam/sarvam-105b"
            integration = {"memory": ":memory:"}
            agent = {
                "name": "lower-py-dag",
                "dag": DAG().node("start", Step.fn("start", lambda ctx: f"ok:{ctx['input']}")),
            }
            tools = []
            environment = {"SARVAM_API_KEY": "$SARVAM_API_KEY"}

        ag = LowerPyDagAgent()
        mod = ag.to_module()
        self.assertEqual(mod["L"], "sarvam/sarvam-105b")
        self.assertEqual(mod["A"]["name"], "lower-py-dag")
        res = ag.run_dag("ping")
        self.assertEqual(res.text, "ok:ping")

        with self.assertRaises(ValueError):
            from liate.orchestration import PlannerRunner
            PlannerRunner._sanitize_steps(
                [{"id": "bad", "type": "tool", "tool": "missing_tool"}],
                5,
                {"tools": {}, "subAgentNames": []},
            )

        with tempfile.TemporaryDirectory() as tmpdir:
            strict_db = os.path.join(tmpdir, "strict.db")
            class StrictResumePy(liate):
                llm = "sarvam/sarvam-105b"
                agent = {
                    "name": "strict-py",
                    "durable": strict_db,
                    "dag": DAG().node("n1", Step.fn("n1", lambda _: "ok")),
                }
            sa = StrictResumePy()
            try:
                sa.run_dag("seed", {"durable": True, "runId": "existing_id"})
                with self.assertRaises(RuntimeError):
                    sa.resume_dag("missing_run_id")
            finally:
                sa.close()

    def test_python_structured_logs_redaction_and_jsonl_persistence(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            prev_secret = os.environ.get("PY_TEST_LOG_KEY")
            os.environ["PY_TEST_LOG_KEY"] = "sk_py_super_secret_445566"
            try:
                class LoggedPyWorkflow(liate):
                    llm = "sarvam/sarvam-105b"
                    agent = {
                        "name": "py-logged-agent",
                        "workflow": Workflow().tool("s1", "echo_secret", {"token": "Bearer py_bearer_998877", "msg": "hi"}),
                    }
                    tools = [{"name": "echo_secret", "execute": lambda args: f"ok:{args['msg']}"}]
                    environment = {
                        "PY_TEST_LOG_KEY": "$PY_TEST_LOG_KEY",
                        "logs": {"target": tmpdir, "level": "debug"},
                    }

                ag = LoggedPyWorkflow()
                res = ag.run("go")
                self.assertEqual(res.text, "ok:hi")

                ag.get_logger().warn("py-logged-agent", "custom.audit", {"raw": "using sk_py_super_secret_445566", "apiKey": "secret_val_99"})
                entries = ag.get_logs()
                events = [e["event"] for e in entries]
                self.assertIn("workflow.start", events)
                self.assertIn("tool.call", events)
                self.assertIn("tool.result", events)
                self.assertIn("workflow.end", events)
                self.assertIn("custom.audit", events)

                reader = AgentLogger(tmpdir)
                self.assertIn("py-logged-agent", list_logged_agents(reader))
                log_path = reader.get_log_file_path("py-logged-agent")
                self.assertIsNotNone(log_path)
                with open(log_path, "r", encoding="utf-8") as lf:
                    disk_text = lf.read()
                self.assertNotIn("sk_py_super_secret_445566", disk_text)
                self.assertNotIn("secret_val_99", disk_text)

                reader.clear("py-logged-agent")
                self.assertEqual(reader.query(agent_name="py-logged-agent"), [])
            finally:
                if prev_secret is None:
                    os.environ.pop("PY_TEST_LOG_KEY", None)
                else:
                    os.environ["PY_TEST_LOG_KEY"] = prev_secret

    def test_orchestration_submodules_and_reexports(self):
        from liate.orchestration import dag, executor, graph, plan, step, template, workflow

        self.assertIs(step.Step, Step)
        self.assertIs(workflow.Workflow, Workflow)
        self.assertIs(dag.DAG, DAG)
        self.assertIs(graph.Graph, Graph)
        self.assertIs(plan.Plan, Plan)
        self.assertIs(template.END, END)
        self.assertTrue(callable(executor.execute_step_spec))
        self.assertTrue(callable(executor.has_local_callables))


if __name__ == "__main__":
    unittest.main()
