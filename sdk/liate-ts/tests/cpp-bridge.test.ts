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

    const dag = bridge.aumValidateDag({
      nodes: { fetch: {}, merge: { dependsOn: ["fetch"] } },
      edges: []
    });
    expect(dag.ok).toBe(true);
    expect(dag.data.waves).toEqual([["fetch"], ["merge"]]);
  });
});
