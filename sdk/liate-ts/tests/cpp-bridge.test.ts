import { describe, expect, test } from "bun:test";
import { getNativeCppBridge } from "@/core/cpp-bridge";

describe("Native C++23 Engine Bridge (liate.dll via bun:ffi)", () => {
  test("loads liate.dll and executes AUM normalize + DAG waves via C++23 + Rust", () => {
    const bridge = getNativeCppBridge();
    expect(bridge).not.toBeNull();
    expect(bridge.version()).toBe("0.6.0");

    const parsed = bridge.aumParse(
      JSON.stringify({
        llm: "sarvam/sarvam-105b",
        agent: { name: "BunCppBridgeAgent" },
        tools: ["builtin:math"]
      })
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.data.A.name).toBe("BunCppBridgeAgent");

    const parsedCpp = bridge.aumParse(`
      #include "liate/agent.hpp"
      class DirectCppAgent : public liate::Agent {
       public:
        DirectCppAgent() {
          llm = "sarvam/sarvam-105b";
          agent = { .name = "DirectCppAgent", .max_steps = 4 };
          tools = {"builtin:math"};
        }
      };
    `);
    expect(parsedCpp.ok).toBe(true);
    expect(parsedCpp.data.L).toBe("sarvam/sarvam-105b");
    expect(parsedCpp.data.A.name).toBe("DirectCppAgent");
    expect(parsedCpp.data.A.maxSteps).toBe(4);

    const dag = bridge.aumValidateDag({
      nodes: { fetch: {}, merge: { dependsOn: ["fetch"] } },
      edges: []
    });
    expect(dag.ok).toBe(true);
    expect(dag.data.waves).toEqual([["fetch"], ["merge"]]);

    const semver = bridge.aumCompareSemver("0.6.0", "0.5.1");
    expect(semver.ok).toBe(true);
    expect(semver.data).toBe(1);

    const extracted = bridge.omExtractJson("```json\n{\"status\":\"ready\"}\n```");
    expect(extracted.ok).toBe(true);
    expect(extracted.data.status).toBe("ready");

    const sandboxOk = bridge.evalSandboxUrl("https://api.sarvam.ai/v2/chat/completions", { allowedDomains: ["api.sarvam.ai"] });
    expect(sandboxOk.ok).toBe(true);
    const sandboxBlocked = bridge.evalSandboxUrl("http://127.0.0.1:7071/secret", { allowedDomains: ["api.sarvam.ai"] });
    expect(sandboxBlocked.ok).toBe(false);

    const dagExec = bridge.runDag(
      {
        nodes: {
          a: { value: "hello-{{vars.who}}" },
          b: { dependsOn: ["a"], value: "{{nodes.a}}-world" }
        }
      },
      "run",
      { who: "liate" }
    );
    expect(dagExec.ok).toBe(true);
    expect(dagExec.waves).toEqual([["a"], ["b"]]);
    expect(dagExec.nodeOutputs.b).toBe("hello-liate-world");

    const card = bridge.buildA2ACard({ A: { name: "BridgeCardAgent" } }, "https://liate.dev");
    expect(card.ok).toBe(true);
    expect(card.data.name).toBe("BridgeCardAgent");
  });
});
