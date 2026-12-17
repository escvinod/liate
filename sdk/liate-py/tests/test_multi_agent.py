import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../src")))

from liate import AgentLogger, MultiAgent, Team, liate
from liate.orchestration import MultiAgentRunner, validate_multi_agent_spec


class TestPythonMultiAgent(unittest.TestCase):
    def test_supervisor_delegation_blackboard_and_redacted_audit_logs(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            secret = "sk_team_secret_889900"

            class ResearchAgent(liate):
                L = "sarvam/sarvam-105b"
                A = {"name": "researcher"}

                def run(self, prompt, options=None):
                    return {
                        "text": f"Facts extracted for: {prompt.splitlines()[0]} (key={secret})",
                        "data": {"facts": ["growth:+22%"], "state": {"researched": True}},
                        "model": "sarvam/sarvam-105b",
                    }

            class WriterAgent(liate):
                L = "sarvam/sarvam-105b"
                A = {"name": "writer"}

                def run(self, prompt, options=None):
                    bb = (options or {}).get("context", {}).get("blackboard", {})
                    return f"Brief[{bb.get('tier', 'std')}|{bb.get('researched')}]: {prompt.splitlines()[0]}"

            def supervisor_fn(prompt, ctx):
                tools = ctx["tools"]
                tools["update_blackboard"]({"patch": {"tier": "enterprise"}})
                r1 = json.loads(tools["delegate_to_researcher"]({"task": "Collect FY26 ARR metrics"}))
                r2 = json.loads(tools["delegate_to_writer"]({"task": f"Summarize {r1['output']}"}))
                return {
                    "text": f"SupervisorFinal -> {r2['output']}",
                    "data": {"ok": True},
                }

            team = MultiAgent.supervisor(
                name="exec-brief-team",
                supervisor=supervisor_fn,
                agents={
                    "researcher": ResearchAgent(),
                    "writer": WriterAgent,  # uninstantiated class shorthand
                },
                roles={
                    "researcher": {"role": "analyst", "intent": "Research metrics"},
                    "writer": {"role": "editor", "intent": "Write briefs"},
                },
            )

            class ExecTeamAgent(liate):
                llm = "sarvam/sarvam-105b"
                agent = {"name": "exec-brief-team", "team": team}
                environment = {"TEAM_SECRET": secret, "logs": {"target": tmpdir, "level": "debug"}}

            ag = ExecTeamAgent()
            res = ag.run("Prepare Q4 report")
            self.assertEqual(res.finish_reason, "stop")
            self.assertEqual(res.raw["mode"], "supervisor")
            self.assertEqual(res.raw["handoffChain"], ["researcher", "writer"])
            self.assertTrue(res.raw["blackboard"]["state"]["researched"])
            self.assertEqual(res.raw["blackboard"]["state"]["tier"], "enterprise")
            self.assertIn("Brief[enterprise|True]", res.text)

            # Module export cleanly serializes MultiAgent without Python callables failing json.dumps
            dumped = json.dumps(ag.to_module())
            self.assertIn("exec-brief-team", dumped)

            # Audit log records team events and masks the secret
            logger = AgentLogger(tmpdir)
            events = [e["event"] for e in logger.query(agent_name="exec-brief-team")]
            self.assertIn("team.start", events)
            self.assertIn("team.turn", events)
            self.assertIn("team.end", events)
            log_path = logger.get_log_file_path("exec-brief-team")
            with open(log_path, "r", encoding="utf-8") as lf:
                disk_log = lf.read()
            self.assertNotIn(secret, disk_log)

    def test_handoff_peer_transfers_and_max_handoffs_guard(self):
        def triage(prompt, ctx):
            res_msg = ctx["tools"]["handoff_to_billing"]({
                "reason": "Invoice discrepancy",
                "context": "Check charge #404",
                "statePatch": {"triaged": True},
            })
            return {"text": res_msg}

        def billing(prompt, ctx):
            return {
                "text": "Escalating refund approval",
                "handoffTo": "refunds",
                "reason": "Needs final refund authorization",
                "state": {"billingVerified": True},
            }

        def refunds(prompt, ctx):
            state = ctx["blackboard"]["state"]
            return f"Approved(triaged={state.get('triaged')},billing={state.get('billingVerified')}): {prompt.splitlines()[0]}"

        handoff_team = Team.handoff(
            name="support-handoff",
            entry="triage",
            agents={"triage": triage, "billing": billing, "refunds": refunds},
            max_handoffs=4,
        )
        res = handoff_team.run("Refund charge #404")
        self.assertEqual(res["mode"], "handoff")
        self.assertEqual(res["handoffChain"], ["triage", "billing", "refunds"])
        self.assertIn("Approved(triaged=True,billing=True)", res["text"])

        # Ping-pong exceeding max_handoffs must fail loudly
        loop_team = MultiAgent.handoff(
            name="ping-pong",
            entry="a",
            max_handoffs=2,
            agents={
                "a": lambda _p, _c: {"text": "to b", "handoffTo": "b"},
                "b": lambda _p, _c: {"text": "to a", "handoffTo": "a"},
            },
        )
        with self.assertRaises(RuntimeError) as err:
            loop_team.run("loop")
        self.assertIn("exceeded maxHandoffs (2)", str(err.exception))

    def test_swarm_round_robin_and_moderator_routing(self):
        rr_team = MultiAgent.swarm(
            name="rr-swarm",
            strategy="round-robin",
            max_rounds=3,
            agents={
                "proposer": lambda _p, ctx: {"text": f"idea-r{ctx['round']}", "state": {"round": ctx["round"]}},
                "critic": lambda _p, ctx: (
                    {"text": "Consensus reached", "data": {"consensus": True}}
                    if ctx["round"] == 2
                    else {"text": "Needs iteration"}
                ),
            },
            synthesizer=lambda prompt, ctx: f"Synth(messages={len(ctx['blackboard']['messages'])},round={ctx['blackboard']['state']['round']})",
        )
        rr_res = rr_team.run("Pick launch strategy")
        self.assertEqual(rr_res["mode"], "swarm")
        self.assertEqual(rr_res["blackboard"]["state"]["round"], 2)
        self.assertIn("Synth(messages=4,round=2)", rr_res["text"])

        turns = {"step": 0}

        def mod_fn(_prompt, _ctx):
            turns["step"] += 1
            if turns["step"] == 1:
                return {"text": json.dumps({"next": "sec", "instruction": "Audit auth", "done": False})}
            return {"text": json.dumps({"done": True, "finalAnswer": "Moderator Approved"})}

        mod_team = MultiAgent.swarm(
            name="mod-swarm",
            strategy="moderator",
            moderator=mod_fn,
            max_turns=4,
            agents={
                "sec": lambda _p, _c: {"text": "No vulns", "state": {"audited": True}},
                "ops": lambda _p, _c: {"text": "Ready"},
            },
        )
        mod_res = mod_team.run("Verify deploy")
        self.assertEqual(mod_res["text"], "Moderator Approved")
        self.assertEqual(mod_res["handoffChain"], ["sec"])
        self.assertTrue(mod_res["blackboard"]["state"]["audited"])

    def test_broadcast_parallel_and_pipeline_heterogeneous_targets(self):
        bcast = MultiAgent.broadcast(
            name="panel",
            max_concurrency=2,
            agents={
                "legal": lambda p: {"text": f"legal:{p}", "state": {"legal": "ok"}},
                "finance": lambda p: {"text": f"fin:{p}", "state": {"fin": "ok"}},
                "risk": lambda p: {"text": f"risk:{p}"},
            },
            synthesizer=lambda _p, ctx: f"Panel={','.join(sorted(ctx['outputs'].keys()))}|legal={ctx['blackboard']['state']['legal']}",
        )
        b_res = bcast.run("M&A check")
        self.assertEqual(b_res["mode"], "broadcast")
        self.assertIn("Panel=finance,legal,risk|legal=ok", b_res["text"])

        # Pipeline mixing inline dict spec (custom mock run), class constructor, and callable
        class UpperStage:
            def run(self, prompt, options=None):
                return prompt.splitlines()[0].upper()

        pipe = MultiAgent.pipeline(
            ["normalize", "tag"],
            {
                "normalize": UpperStage,
                "tag": lambda p, ctx: f"DONE:{ctx['outputs']['normalize']['text']}:{ctx['mode']}",
            },
        )
        p_res = MultiAgentRunner.execute(pipe, "hello team")
        self.assertEqual(p_res["mode"], "pipeline")
        self.assertEqual(p_res["text"], "DONE:HELLO TEAM:pipeline")

        with self.assertRaises(ValueError):
            validate_multi_agent_spec({"mode": "handoff", "agents": {"a": {}}, "entry": "missing"})


if __name__ == "__main__":
    unittest.main()
