/**
 * Liate — Runtime for Object-Oriented Agents.
 * Build Once, Run Anywhere — C++23 + Rust Core · A Class is an Agent · L·I·A·T·E.
 *
 * Universal Runtime Entrypoint & SDK Exports
 *
 * Usage:
 *   import { liate } from "@openliate/liate";
 *   class MyAgent extends liate { llm; integration; agent; tools; environment; }
 *   // (1-letter L · I · A · T · E shorthand is also supported)
 */

// 1. The 5 Layers (llm · integration · agent · tools · environment | L · I · A · T · E)
export * from "@/layers/llm/model";
export * from "@/layers/integration/memory/session";
export * from "@/layers/integration/memory/adapters/registry";
export * from "@/layers/integration/knowledge/manager";
export * from "@/layers/integration/knowledge/embeddings";
export * from "@/layers/integration/knowledge/sources/pgvector";
export * from "@/layers/integration/knowledge/sources/pinecone";
export * from "@/layers/integration/resolver";
export * from "@/layers/integration/context/context";
export * from "@/layers/integration/repo/resolver";
export * from "@/layers/integration/lib/loader";
export * from "@/layers/integration/connectors/registry";
export * from "@/layers/agent/harness/agent";
export * from "@/layers/agent/framework";
export * from "@/layers/agent/loop/react";
export * from "@/layers/agent/skills/resolver";
export * from "@/layers/agent/orchestration/subagent";
export * from "@/layers/agent/orchestration/step";
export * from "@/layers/agent/orchestration/workflow";
export * from "@/layers/agent/orchestration/dag";
export * from "@/layers/agent/orchestration/graph";
export * from "@/layers/agent/orchestration/multi-agent";
export * from "@/layers/agent/orchestration/plan";
export * from "@/layers/agent/versioning/store";
export * from "@/layers/agent/versioning/diff";
export * from "@/layers/agent/a2a/card";
export * from "@/layers/agent/a2a/client";
export * from "@/layers/agent/a2a/server";
export * from "@/layers/agent/checkpoint/store";
export * from "@/layers/agent/checkpoint/durable";
export * from "@/layers/agent/schema/structured";
export * from "@/layers/agent/eval/scorers";
export * from "@/layers/agent/eval/specs";
export * from "@/layers/agent/eval/runner";
export * from "@/layers/agent/types";
export * from "@/runtime/cron";
export * from "@/layers/tools/mcp/client";
export * from "@/layers/tools/mcp/server";
export * from "@/layers/tools/mcp/inline";
export * from "@/layers/tools/builtin/registry";
export * from "@/layers/tools/api/builder";
export * from "@/layers/tools/api/registry";
export * from "@/layers/tools/registry/resolver";
export * from "@/layers/environment/resolver";
export * from "@/layers/environment/logs";
export * from "@/layers/environment/sandbox/guard";
export * from "@/layers/environment/telemetry/tracer";
export * from "@/layers/environment/types";

// Canonical exports to resolve cross-layer duplicates
export type { AgentTool, ToolCall, SubAgentSpec } from "@/layers/agent/types";

// 2. Core Specification, AUM & OM Engine + Scaffolder + System FS
export * from "@/core/spec";
export * from "@/core/aum";
export * from "@/core/om";
export * from "@/core/fs";
export * from "@/core/schema";
export * from "@/core/version";
export { getNativeCppBridge } from "@/core/cpp-bridge";
export * from "@/scaffold/project";
export { builtinFsTool } from "@/layers/tools/builtin/fs";

// 3. Default Export: The universal base class
import { liate } from "@/core/om";
export default liate;

// 4. CLI Direct Execution Entrypoint (only if run directly as script)
if (typeof import.meta !== "undefined" && import.meta.main && process.argv[1] && (process.argv[1].endsWith("liate.ts") || process.argv[1].endsWith("liate.js"))) {
  let rawArgs = process.argv.slice(2);
  if (rawArgs[0] === "run") {
    rawArgs = rawArgs.slice(1);
  }
  const { existsSync } = await import("node:fs");
  const defaultEntry = existsSync("liate.json") ? "liate.json" : "agent.json";
  const targetFile = rawArgs[0] && !rawArgs[0].startsWith("-") ? rawArgs[0] : defaultEntry;
  const prompt = (rawArgs[0] && !rawArgs[0].startsWith("-") ? rawArgs.slice(1) : rawArgs).join(" ") || "Hello! Confirm you are running pure Liate.";

  try {
    const agent = await liate.load(targetFile);
    const layerA = agent.A ?? agent.Agent ?? agent.agent;
    const agentName = (typeof layerA === "object" ? layerA?.name : layerA) || "Agent";
    console.log(`[Liate] Running ${targetFile} (Agent: ${agentName})...`);
    console.log(`[Prompt] "${prompt}"\n`);
    const result = await agent.run(prompt);
    console.log(`[Response]\n${result.text}\n`);
    console.log(`[Stats] Steps: ${result.totalSteps} | Duration: ${result.durationMs}ms | Finish: ${result.finishReason}`);
    await agent.close();
    process.exit(0);
  } catch (err: any) {
    console.error(`[Liate Error] ${err.message}`);
    process.exit(1);
  }
}
