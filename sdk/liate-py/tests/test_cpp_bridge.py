import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../src")))

from liate._cpp_bridge import (  # noqa: E402
    cpp_aum_normalize,
    cpp_aum_validate_dag,
    cpp_om_redact,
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


if __name__ == "__main__":
    unittest.main()
