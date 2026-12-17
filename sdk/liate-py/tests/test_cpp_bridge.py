import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../src")))

from liate._cpp_bridge import (  # noqa: E402
    cpp_aum_compare_semver,
    cpp_aum_normalize,
    cpp_aum_parse,
    cpp_aum_validate_dag,
    cpp_build_a2a_card,
    cpp_eval_sandbox_url,
    cpp_om_extract_json,
    cpp_om_redact,
    cpp_run_dag,
    is_native_cpp_available,
    native_version,
)


class TestCppBridge(unittest.TestCase):
    def test_native_cpp_library_roundtrips(self):
        self.assertTrue(is_native_cpp_available())
        self.assertEqual(native_version(), "0.6.0")

        norm = cpp_aum_normalize({
            "llm": "sarvam/sarvam-105b",
            "agent": {"name": "PyCppBridgeAgent"},
            "tools": ["builtin:math"],
        })
        self.assertEqual(norm["L"], "sarvam/sarvam-105b")
        self.assertEqual(norm["A"]["name"], "PyCppBridgeAgent")

        cpp_mod = cpp_aum_parse(
            '#include "liate/agent.hpp"\n'
            'class PyCppParsed : public liate::Agent { public: PyCppParsed() { '
            'llm = "sarvam/sarvam-105b"; agent = { .name = "PyCppParsed", .max_steps = 3 }; '
            'tools = {"builtin:math"}; } };'
        )
        self.assertEqual(cpp_mod["A"]["name"], "PyCppParsed")
        self.assertEqual(cpp_mod["A"]["maxSteps"], 3)

        topo = cpp_aum_validate_dag({
            "nodes": {"a": {}, "b": {"dependsOn": ["a"]}},
            "edges": [],
        })
        self.assertEqual(topo["order"], ["a", "b"])
        self.assertEqual(topo["waves"], [["a"], ["b"]])

        redacted = cpp_om_redact(
            {"auth": "Bearer sk_live_secretvalue999"},
            secrets=["sk_live_secretvalue999"],
        )
        self.assertNotIn("sk_live_secretvalue999", redacted["auth"])

        self.assertEqual(cpp_aum_compare_semver("0.6.0", "0.5.1"), 1)
        self.assertEqual(cpp_om_extract_json('```json\n{"engine":"liate.cpp"}\n```')["engine"], "liate.cpp")
        self.assertTrue(cpp_eval_sandbox_url("https://api.openai.com/v1/models", {"allowedDomains": ["api.openai.com"]})["ok"])
        self.assertFalse(cpp_eval_sandbox_url("http://127.0.0.1:8080/", {"allowedDomains": ["api.openai.com"]})["ok"])

        dag_res = cpp_run_dag(
            {"nodes": {"step1": {"value": "alpha"}, "step2": {"dependsOn": ["step1"], "value": "{{nodes.step1}}-beta"}}},
            "run",
        )
        self.assertTrue(dag_res["ok"])
        self.assertEqual(dag_res["nodeOutputs"]["step2"], "alpha-beta")

        card = cpp_build_a2a_card({"A": {"name": "PyA2ACppAgent"}}, "https://liate.dev")
        self.assertEqual(card["name"], "PyA2ACppAgent")


if __name__ == "__main__":
    unittest.main()
