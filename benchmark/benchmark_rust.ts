import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  AUM,
  liate
} from "../sdk/liate-ts/src/liate";
import {
  isRustEngineLoaded,
  rustAumValidateDag,
  rustOmPrepareRun
} from "../sdk/liate-ts/src/core/rust-bridge";
import { StructuredOutputResolver } from "../sdk/liate-ts/src/layers/agent/schema/structured";
import { EnvironmentResolver } from "../sdk/liate-ts/src/layers/environment/resolver";
import { redactLogData } from "../sdk/liate-ts/src/layers/environment/logs";
import { compareSemver, parseSemver, satisfiesVersionRange } from "../sdk/liate-ts/src/core/version";

EnvironmentResolver.loadEnv();

function benchSync(label: string, iterations: number, fn: () => void) {
  // Warmup
  for (let i = 0; i < 25; i++) fn();

  const memStart = process.memoryUsage().heapUsed;
  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) {
    fn();
  }
  const elapsedMs = performance.now() - t0;
  const memDelta = Math.max(0, process.memoryUsage().heapUsed - memStart);
  const avgUs = (elapsedMs / iterations) * 1000;
  const opsPerSec = Math.round((iterations / elapsedMs) * 1000);

  console.log(
    `   [PASS] ${label.padEnd(44)} | ${elapsedMs.toFixed(2).padStart(7)} ms (${iterations} runs) | ${avgUs.toFixed(2).padStart(7)} us/op | ${opsPerSec.toLocaleString().padStart(9)} ops/sec | +${(memDelta / 1024).toFixed(1)} KB`
  );
  return { label, elapsedMs, avgUs, opsPerSec };
}

class SarvamLiveAgent extends liate {
  llm = "sarvam/sarvam-105b";
  integration = { memory: ":memory:" };
  agent = {
    name: "rust-bench-sarvam",
    version: "0.5.1",
    minLiateVersion: ">=0.5.0 <1.0.0",
    intent: "Headless Rust Core + Live Sarvam AI 105B benchmark agent",
    maxSteps: 4
  };
  tools = ["builtin:math", "builtin:datetime"];
  environment = { SARVAM_API_KEY: "$SARVAM_API_KEY" };
}

class SarvamStructuredAgent extends liate {
  llm = "sarvam/sarvam-105b";
  integration = { memory: ":memory:" };
  agent = {
    name: "rust-bench-structured",
    intent: "Return strict JSON output parsed by Rust liate-om",
    maxSteps: 3,
    outputSchema: z.object({
      runtime: z.string(),
      engine: z.string(),
      sum: z.number()
    })
  };
  tools = ["builtin:math"];
  environment = { SARVAM_API_KEY: "$SARVAM_API_KEY" };
}

async function runRustBenchmarks() {
  console.log("================================================================================================");
  console.log("  LIATE — REAL RUST CORE (AUM + OM via WASM) + LIVE SARVAM AI BENCHMARK SUITE");
  console.log("  Repository: github.com/escvinod/liate | Mode: 100% REAL WASM + REAL SARVAM-105B (NO MOCKS)");
  console.log("================================================================================================\n");

  if (!isRustEngineLoaded()) {
    throw new Error("Rust Core WASM engine (liate.wasm) is not loaded. Run 'bun run build:rust'.");
  }
  if (!process.env.SARVAM_API_KEY?.trim()) {
    throw new Error("SARVAM_API_KEY is missing in .env — required for real live Sarvam benchmark.");
  }
  console.log("[0] Engine Check: RUST_ENGINE_LOADED=true | SARVAM_API_KEY=configured\n");

  // ---------------------------------------------------------------------------
  // CASE 1: RUST AUM MICRO-BENCHMARKS (oxc_parser, DAG, Env, SemVer)
  // ---------------------------------------------------------------------------
  console.log("[1] Rust AUM Core Micro-Benchmarks (1,000 iterations each):");

  const staticTsClass = `
    import { liate } from "@openliate/liate";
    export class SarvamBenchTs extends liate {
      public llm = "sarvam/sarvam-105b";
      public integration = { memory: "sessions/bench" };
      public agent = {
        name: "SarvamBenchTs",
        minLiateVersion: ">=0.5.0 <1.0.0",
        maxSteps: 5,
        dag: {
          nodes: {
            ingest: {},
            analyze: { dependsOn: ["ingest"] },
            summarize: { dependsOn: ["ingest"] },
            merge: { dependsOn: ["analyze", "summarize"] }
          }
        }
      };
      public tools = ["builtin:math", "builtin:datetime"];
      public environment = { SARVAM_API_KEY: "$SARVAM_API_KEY" };
    }
  `;

  const dagPayload = {
    nodes: {
      ingest: {},
      fetch_ctx: { dependsOn: ["ingest"] },
      score_risk: { dependsOn: ["ingest"] },
      synth: { dependsOn: ["fetch_ctx", "score_risk"] }
    }
  };

  const parsedSample = AUM.parse(staticTsClass);

  benchSync("Rust AUM.parse(TS OOP Class via oxc)", 1000, () => {
    const mod = AUM.parse(staticTsClass);
    if (mod.L !== "sarvam/sarvam-105b") throw new Error("Unexpected parse result");
  });

  benchSync("Rust AUM.validateDAG(Diamond Topology)", 1000, () => {
    const topo = rustAumValidateDag(dagPayload);
    if (!topo || topo.waves.length !== 3) throw new Error("Unexpected DAG waves");
  });

  benchSync("Rust AUM.resolveEnvironment($VAR)", 1000, () => {
    const res = AUM.resolveEnvironment(parsedSample, { SARVAM_API_KEY: "sk_bench_1234567890" });
    if (res.E.SARVAM_API_KEY !== "sk_bench_1234567890") throw new Error("Env resolve mismatch");
  });

  benchSync("Rust AUM SemVer Parse + Range Check", 1000, () => {
    const p = parseSemver("v0.5.1-rc.1+build.9");
    if (!p || compareSemver("0.5.1", "0.5.0") !== 1 || !satisfiesVersionRange("0.5.1", ">=0.5.0 <1.0.0")) {
      throw new Error("SemVer mismatch");
    }
  });

  // ---------------------------------------------------------------------------
  // CASE 2: RUST OM MICRO-BENCHMARKS (Prepare Run Plan, Secret Redaction, JSON)
  // ---------------------------------------------------------------------------
  console.log("\n[2] Rust OM Core Micro-Benchmarks (1,000 iterations each):");

  benchSync("Rust OM prepare_run_plan", 1000, () => {
    const plan = rustOmPrepareRun(
      {
        llm: { default: "sarvam/sarvam-105b", fast: "sarvam/sarvam-30b" },
        agent: { name: "bench-om", maxSteps: 8 },
        environment: { SARVAM_API_KEY: "$SARVAM_API_KEY" }
      },
      { SARVAM_API_KEY: "sk_live_bench_secret_token_999" },
      "default"
    );
    if (!plan || plan.model !== "sarvam/sarvam-105b") throw new Error("OM plan mismatch");
  });

  const dummySecret = "sk_live_bench_secret_token_999";
  const sensitivePayload = {
    Authorization: `Bearer ${dummySecret}`,
    apiKey: dummySecret,
    nested: { detail: `Request with ${dummySecret}`, ok: true }
  };

  benchSync("Rust OM redactLogData(Nested Secrets)", 1000, () => {
    const out = redactLogData(sensitivePayload, [dummySecret]);
    if (JSON.stringify(out).includes(dummySecret)) throw new Error("Secret leaked");
  });

  const mixedOutput = "Here is the computed response:\n```json\n{\"runtime\":\"liate\",\"engine\":\"rust\",\"sum\":700}\n```";
  const outSchema = z.object({ runtime: z.string(), engine: z.string(), sum: z.number() });

  benchSync("Rust OM extract_json + Zod Validate", 1000, () => {
    const check = StructuredOutputResolver.validate(mixedOutput, outSchema);
    if (!check.success) throw new Error("Structured extraction failed");
  });

  // ---------------------------------------------------------------------------
  // CASE 3: LIVE SARVAM 105B SINGLE-TURN BENCHMARK (Rust Boot vs LLM Latency)
  // ---------------------------------------------------------------------------
  console.log("\n[3] Live End-to-End Case A — Single-Turn Sarvam 105B (`class SarvamLiveAgent extends liate`):");
  const liveAgent = new SarvamLiveAgent();
  try {
    const rustPrepT0 = performance.now();
    const mod = liveAgent.toModule();
    const prep = rustOmPrepareRun(
      { L: mod.L, A: mod.A, E: mod.E },
      process.env
    );
    const rustPrepMs = performance.now() - rustPrepT0;
    if (!prep || prep.secretValues.length === 0) {
      throw new Error("Expected resolved SARVAM_API_KEY inside Rust OM secretValues");
    }

    const t0 = performance.now();
    const res = await liveAgent.run("In one short sentence, state what Liate is built for.");
    const totalMs = Math.round(performance.now() - t0);

    // Verify secret redaction through Rust OM on a simulated log containing the real live key
    const realKey = process.env.SARVAM_API_KEY!;
    const redactedSample = redactLogData({ auth: `Bearer ${realKey}`, model: res.model }, [realKey]);
    if (JSON.stringify(redactedSample).includes(realKey)) {
      throw new Error("CRITICAL: Real SARVAM_API_KEY was not redacted by Rust OM!");
    }

    console.log(`   [PASS] Rust AUM+OM Prep Overhead : ${rustPrepMs.toFixed(3)} ms`);
    console.log(`   [PASS] Live Sarvam 105B Turn     : ${totalMs} ms | steps=${res.totalSteps} | finish=${res.finishReason} | model=${res.model}`);
    console.log(`   [PASS] Rust Secret Redaction     : verified zero SARVAM_API_KEY leakage (${redactedSample.auth})`);
    console.log(`   Output: "${res.text.trim()}"`);
  } finally {
    await liveAgent.close();
  }

  // ---------------------------------------------------------------------------
  // CASE 4: LIVE SARVAM 105B TOOL-CALLING REACT LOOP BENCHMARK
  // ---------------------------------------------------------------------------
  console.log("\n[4] Live End-to-End Case B — Multi-Step Tool-Calling Loop (Sarvam 105B + builtin:math):");
  const toolAgent = new SarvamLiveAgent();
  try {
    const t0 = performance.now();
    const res = await toolAgent.run("Use builtin:math to compute (47 * 13) + 89 and return only the final integer.");
    const totalMs = Math.round(performance.now() - t0);
    const calledTools = res.steps.flatMap((s) => (s.toolCalls || []).map((tc) => tc.name));
    if (!res.text.includes("700")) {
      throw new Error(`Expected '700' in tool result output, got: ${res.text}`);
    }
    console.log(`   [PASS] Multi-Step Tool Run       : ${totalMs} ms | steps=${res.totalSteps} | tools=${JSON.stringify(calledTools)} | answer=${res.text.trim()}`);
  } finally {
    await toolAgent.close();
  }

  // ---------------------------------------------------------------------------
  // CASE 5: LIVE SARVAM 105B STRUCTURED OUTPUT + RUST JSON EXTRACTION BENCHMARK
  // ---------------------------------------------------------------------------
  console.log("\n[5] Live End-to-End Case C — Structured Output Contract (Sarvam 105B + Rust om_extract_json):");
  const structAgent = new SarvamStructuredAgent();
  try {
    const t0 = performance.now();
    const res = await structAgent.run(
      'Use builtin:math to compute 350 + 350, then return JSON with runtime="liate", engine="rust", sum=700.'
    );
    const totalMs = Math.round(performance.now() - t0);
    const parsed = StructuredOutputResolver.validate(
      res.text,
      z.object({ runtime: z.string(), engine: z.string(), sum: z.number() })
    );
    if (!parsed.success || parsed.data.sum !== 700) {
      throw new Error(`Structured validation mismatch: ${res.text}`);
    }
    console.log(`   [PASS] Live Structured Run       : ${totalMs} ms | steps=${res.totalSteps} | parsed=${JSON.stringify(parsed.data)}`);
  } finally {
    await structAgent.close();
  }

  console.log("\n================================================================================================");
  console.log("  ALL REAL RUST CORE + LIVE SARVAM 105B BENCHMARK CASES PASSED (ZERO MOCKS)");
  console.log("================================================================================================");
}

runRustBenchmarks().catch((err) => {
  console.error("\n[BENCHMARK FAILED]:", err?.message || err);
  process.exit(1);
});
