import { writeFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
  Tracer,
  aggregateSpans,
  EvalRunner,
  Scorers,
  buildEvalCasesFromSpecs,
  resolveEvalScorer,
  ReActLoop,
  Agent,
  AgentLogger,
  AUM,
  CheckpointStore,
  EnvironmentResolver,
  DAG,
  Step,
  Session,
  BUILTIN_TOOLS,
  liate,
  listLoggedAgents,
  type LLMFunctionCaller
} from "../src/liate";
import { app } from "../src/runtime/hono";
import { createEdgeApp } from "../src/runtime/wasm";
import { resilientFetch } from "../src/layers/llm/transport/fetch";
import {
  clearApiToolPresets,
  listApiToolPresets,
  registerApiToolPreset
} from "../src/layers/tools/api/registry";
import { ToolRegistry } from "../src/layers/tools/registry/resolver";
import { resolveInteractiveHitl } from "../src/cli/hitl";
import { formatLogLine } from "../src/cli/console";
import { PLAN_APPROVAL_TOOL, PLAN_CHECKPOINT_MARKER } from "../src/layers/agent/orchestration/plan";

describe("Telemetry Tracer & Span Aggregation", () => {
  test("records spans, TTFT, TTFC, and computes p50/p95/p99 stats", () => {
    const tracer = new Tracer("liate-test");
    for (let i = 0; i < 10; i++) {
      const s = tracer.startSpan("llm.chat", { kind: "llm", attributes: { model: "sarvam-105b" } });
      s.markFirstChunk();
      s.markFirstToken();
      s.end("ok");
    }
    const errSpan = tracer.startSpan("llm.chat", { kind: "llm" });
    errSpan.end("error", "timeout");

    const stats = tracer.aggregate()["llm.chat"]!;
    expect(stats.count).toBe(11);
    expect(stats.errorCount).toBe(1);
    expect(stats.p50Ms).toBeGreaterThanOrEqual(0);
    expect(stats.p95Ms).toBeGreaterThanOrEqual(stats.p50Ms);
    expect(stats.avgTtftMs).toBeGreaterThanOrEqual(0);
    expect(stats.avgTtfcMs).toBeGreaterThanOrEqual(0);

    const otlp = tracer.toOtlpJson();
    expect(otlp.resourceSpans[0]!.scopeSpans[0]!.spans.length).toBe(11);
  });

  test("aggregateSpans handles empty array safely", () => {
    expect(aggregateSpans([])).toEqual({});
  });
});

describe("Built-in Scorers & EvalRunner", () => {
  const mockLlm: LLMFunctionCaller = {
    async chat(messages, options) {
      const last = messages[messages.length - 1]!;
      if (last.role === "user" && last.content.includes("2+2")) {
        return {
          model: "test-model",
          text: "",
          toolCalls: [{ id: "tc1", name: "calculator", arguments: { expression: "2+2" } }]
        };
      }
      const toolMsg = [...messages].reverse().find((m) => m.role === "tool");
      const out = toolMsg ? JSON.stringify({ result: 4 }) : "Hello Liate";
      options?.onToken?.(out);
      return { model: "test-model", text: out };
    }
  };

  test("evaluates tool calls, Zod schema, latency budget, and generates Markdown report", async () => {
    const ResultSchema = z.object({ result: z.number() });

    const report = await EvalRunner.run(
      async (prompt, opts) => {
        const mem = new Session(":memory:");
        return ReActLoop.execute(
          prompt,
          mockLlm,
          mem,
          [BUILTIN_TOOLS.math!],
          { agentName: "eval_agent", intent: "Test", sessionId: mem.sessionId, state: {} },
          { ...(opts || {}), model: "test-model" }
        );
      },
      [
        {
          id: "c1",
          name: "Math + Schema",
          input: "Compute 2+2",
          scorers: [
            Scorers.toolCallMatch(["calculator"]),
            Scorers.jsonSchema(ResultSchema),
            Scorers.latencyBudget(500)
          ]
        },
        {
          id: "c2",
          name: "Greeting",
          input: "Say hi",
          expected: "Hello Liate",
          scorers: [Scorers.exactMatch(), Scorers.regex(/Liate/)]
        }
      ],
      { suiteName: "Test Eval Suite", concurrency: 2, minPassRate: 1.0 }
    );

    expect(report.passedThreshold).toBe(true);
    expect(report.passedCases).toBe(2);
    expect(report.passRate).toBe(1);
    expect(report.latency.avgTtftMs).toBeGreaterThanOrEqual(0);

    const md = EvalRunner.formatMarkdown(report);
    expect(md).toContain("Test Eval Suite — PASS");
    expect(md).toContain("Math + Schema");
  });

  test("marks suite failed when below minPassRate", async () => {
    const report = await EvalRunner.run(
      async () => ({
        text: "wrong",
        steps: [],
        totalSteps: 1,
        model: "m",
        durationMs: 1,
        finishReason: "stop"
      }),
      [{ input: "test", expected: "expected", scorers: [Scorers.exactMatch()] }],
      { minPassRate: 1.0 }
    );

    expect(report.passedThreshold).toBe(false);
    expect(report.failedCases).toBe(1);
  });
});

describe("Layer [E] Structured Agent Logger (logs.ts)", () => {
  test("persists redacted JSONL logs, filters queries, preserves environment.logs config, and serves Hono/CLI logs", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "liate-logs-"));
    const prevKey = process.env.TEST_LOG_SECRET;
    process.env.TEST_LOG_SECRET = "sk_live_supersecret_99887766";

    try {
      // 1. Direct AgentLogger JSONL persistence + secret redaction + filtering
      const logger = new AgentLogger({ target: logDir, level: "debug" }, ["my_runtime_token_123456"]);
      logger.debug("alpha-agent", "llm.request", { step: 1, apiKey: "sk-raw-key-11223344", authHeader: "Bearer tok_abcdef12345" }, { runId: "run_1" });
      logger.info("alpha-agent", "tool.call", { tokenEcho: "my_runtime_token_123456" }, { runId: "run_1", durationMs: 12 });
      logger.error("alpha-agent", "tool.error", { message: "Failed using my_runtime_token_123456" }, { runId: "run_2", message: "bad call" });

      const diskFile = logger.getLogFilePath("alpha-agent")!;
      expect(existsSync(diskFile)).toBe(true);
      const rawJsonl = readFileSync(diskFile, "utf-8");
      expect(rawJsonl).not.toContain("sk-raw-key-11223344");
      expect(rawJsonl).not.toContain("tok_abcdef12345");
      expect(rawJsonl).not.toContain("my_runtime_token_123456");

      // Fresh logger instance reads persisted JSONL from disk
      const reader = new AgentLogger(logDir);
      expect(listLoggedAgents(reader)).toContain("alpha-agent");
      expect(reader.query({ agentName: "alpha-agent", minLevel: "warn" })).toHaveLength(1);
      expect(reader.query({ agentName: "alpha-agent", runId: "run_1" })).toHaveLength(2);
      expect(reader.query({ agentName: "alpha-agent", limit: 1 })[0]!.event).toBe("tool.error");

      // 2. ReActLoop + HITL checkpoint pause logging
      const mem = new Session(":memory:");
      const chkStore = new CheckpointStore();
      const hitlLlm: LLMFunctionCaller = {
        async chat() {
          return {
            model: "test-model",
            text: "",
            toolCalls: [{ id: "tc_hitl", name: "calculator", arguments: { expression: "6*7" } }]
          };
        }
      };
      const paused = await ReActLoop.execute(
        "compute 6*7",
        hitlLlm,
        mem,
        [BUILTIN_TOOLS.math!],
        { agentName: "react-log-agent", intent: "Math", sessionId: mem.sessionId, state: {} },
        { model: "test-model", requireApproval: true, checkpointStore: chkStore, logger, runId: "run_hitl" }
      );
      expect(paused.finishReason).toBe("paused_for_approval");
      const reactEvents = logger.query({ agentName: "react-log-agent", runId: "run_hitl" }).map((e) => e.event);
      expect(reactEvents).toContain("llm.request");
      expect(reactEvents).toContain("llm.response");
      expect(reactEvents).toContain("hitl.pause");

      // 3. Lowercase `environment.logs` wiring on `liate` class + DAG execution + secret scrubbing
      class LoggedDagAgent extends liate {
        llm = "sarvam/sarvam-105b";
        agent = {
          name: "logged-dag-agent",
          dag: new DAG().node("calc", Step.tool("calc", "math", { expression: "10+5", secretHint: "sk_live_supersecret_99887766" }))
        };
        tools = [BUILTIN_TOOLS.math!];
        environment = {
          TEST_LOG_SECRET: "$TEST_LOG_SECRET",
          logs: { target: logDir, level: "info" }
        };
      }

      const dagAgent = new LoggedDagAgent();
      const parsed = AUM.parse(dagAgent.toModule());
      expect((parsed.E as any).logs).toEqual({ target: logDir, level: "info" });
      const resolvedEnv = EnvironmentResolver.resolve(parsed.E || {});
      expect(resolvedEnv.TEST_LOG_SECRET).toBe("sk_live_supersecret_99887766");
      expect(resolvedEnv.logs).toBeUndefined();

      const dagRes = await dagAgent.runDAG("run calc");
      expect(dagRes.text).toContain("15");
      const dagLogs = dagAgent.getLogs ? await dagAgent.getLogs() : [];
      const dagEvents = dagLogs.map((e) => e.event);
      expect(dagEvents).toContain("dag.start");
      expect(dagEvents).toContain("tool.call");
      expect(dagEvents).toContain("tool.result");
      expect(dagEvents).toContain("dag.end");

      // Ensure $TEST_LOG_SECRET was redacted in logged-dag-agent.jsonl too
      const dagDisk = readFileSync(join(logDir, "logged-dag-agent.jsonl"), "utf-8");
      expect(dagDisk).not.toContain("sk_live_supersecret_99887766");

      // 4. Hono GET /logs endpoint
      const httpRes = await app.request(`/logs?dir=${encodeURIComponent(logDir)}&agent=alpha-agent&minLevel=info`);
      expect(httpRes.status).toBe(200);
      const httpBody = await httpRes.json() as any;
      expect(httpBody.success).toBe(true);
      expect(httpBody.count).toBe(2);

      const badRes = await app.request(`/logs?dir=${encodeURIComponent(logDir)}&level=bogus`);
      expect(badRes.status).toBe(400);

      // 5. CLI `liate logs` subprocess (--json + --clear)
      const liateRoot = resolve(import.meta.dir, "..");
      const cliOut = Bun.spawnSync({
        cmd: ["bun", "run", "src/cli/index.ts", "logs", "alpha-agent", "--dir", logDir, "--json"],
        cwd: liateRoot,
        stdout: "pipe",
        stderr: "pipe"
      });
      expect(cliOut.exitCode).toBe(0);
      const cliJson = JSON.parse(new TextDecoder().decode(cliOut.stdout));
      expect(cliJson.success).toBe(true);
      expect(cliJson.count).toBe(3);

      // Direct Agent class test helper check
      const directAgent = new Agent({ name: "direct-log-agent", model: "test/m", logs: logDir });
      expect(directAgent.getLogger().getDirectory()).toBe(logDir);
    } finally {
      if (prevKey === undefined) delete process.env.TEST_LOG_SECRET;
      else process.env.TEST_LOG_SECRET = prevKey;
      rmSync(logDir, { recursive: true, force: true });
    }
  });
});

describe("Checkpoints, Flows/Evals APIs & Interactive CLI HITL", () => {
  test("serves /checkpoints with redacted snapshots and resolves interactive CLI HITL edits", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "liate-ui-hitl-"));
    const logDir = join(tmpRoot, "logs");
    const chkDir = join(tmpRoot, "checkpoints");

    try {
      const logger = new AgentLogger(logDir);
      logger.info("ui-agent", "tool.call", { tool: "math", expression: "7*8" }, { runId: "run_ui", durationMs: 3 });

      const formatted = formatLogLine(logger.query({ agentName: "ui-agent" })[0]!);
      expect(formatted).toContain("[INFO] [ui-agent] tool.call");
      expect(formatted).toContain("run=run_ui");

      const store = new CheckpointStore(chkDir);
      const chkId = store.createId();
      store.save({
        checkpointId: chkId,
        agentName: "ui-agent",
        sessionId: "sess_ui",
        step: 1,
        maxSteps: 4,
        model: "sarvam/sarvam-105b",
        systemInstruction: "You are ui-agent",
        messages: [
          { role: "user", content: "use Bearer secret_msg_tok_123456", timestamp: Date.now() }
        ],
        steps: [],
        pendingToolCalls: [
          {
            id: "tc_ui_1",
            name: "http_request",
            arguments: { url: "https://example.com", apiKey: "sk_chk_secret_112233", auth: "Bearer secret_chk_tok_99" }
          }
        ],
        status: "paused",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });

      // 1. GET /checkpoints returns redacted snapshot & validates invalid status
      const chkResp = await app.request(`/checkpoints?dir=${encodeURIComponent(chkDir)}&status=paused`);
      expect(chkResp.status).toBe(200);
      const chkBodyText = await chkResp.text();
      expect(chkBodyText).not.toContain("sk_chk_secret_112233");
      expect(chkBodyText).not.toContain("secret_chk_tok_99");
      expect(chkBodyText).not.toContain("secret_msg_tok_123456");
      const chkJson = JSON.parse(chkBodyText);
      expect(chkJson.success).toBe(true);
      expect(chkJson.pausedCount).toBe(1);
      expect(chkJson.checkpoints[0].checkpointId).toBe(chkId);

      const invalidStatusResp = await app.request(`/checkpoints?status=invalid_state`);
      expect(invalidStatusResp.status).toBe(400);

      // 2. Interactive CLI HITL prompt (`resolveInteractiveHitl`) with JSON arg editing on a Plan checkpoint
      class PlanHitlCliAgent extends liate {
        llm = "sarvam/sarvam-105b";
        agent = {
          name: "plan-hitl-cli",
          plan: { enabled: true, requireApproval: true }
        };
        tools = [BUILTIN_TOOLS.math!];
      }

      const cliAgent = new PlanHitlCliAgent();
      const cliStore = await cliAgent.getCheckpointStore();
      const planChkId = cliStore.createId();
      cliStore.save({
        checkpointId: planChkId,
        agentName: "plan-hitl-cli",
        step: 1,
        maxSteps: 4,
        model: "sarvam/sarvam-105b",
        systemInstruction: PLAN_CHECKPOINT_MARKER,
        messages: [],
        steps: [],
        pendingToolCalls: [
          {
            id: "plan_call_1",
            name: PLAN_APPROVAL_TOOL,
            arguments: {
              goal: "Compute",
              steps: [{ id: "s1", type: "tool", tool: "math", args: { expression: "2+2" } }]
            }
          }
        ],
        status: "paused",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });

      const answers = [
        "e",
        "{invalid-json}",
        JSON.stringify({
          goal: "Compute 9*9",
          steps: [{ id: "s1", type: "tool", tool: "math", args: { expression: "9*9" } }]
        })
      ];
      let qIdx = 0;
      const fakeRl = {
        question: async () => answers[qIdx++] ?? "a"
      } as any;

      const resumed = await resolveInteractiveHitl(
        cliAgent,
        {
          text: "Paused awaiting plan approval",
          steps: [],
          totalSteps: 0,
          model: "sarvam/sarvam-105b",
          durationMs: 0,
          finishReason: "paused_for_approval",
          checkpointId: planChkId,
          pendingApproval: {
            checkpointId: planChkId,
            step: 1,
            toolCalls: cliStore.get(planChkId)!.pendingToolCalls
          }
        },
        fakeRl
      );

      expect(resumed.finishReason).toBe("stop");
      expect(resumed.text).toContain("81");
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test("serves /flows/data and POST /evals/run cleanly", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "liate-flows-evals-"));
    const logDir = join(tmpDir, "logs");
    const agentFile = join(tmpDir, "flow-agent.ts");

    writeFileSync(
      agentFile,
      `
import { liate, DAG, Step } from "${resolve(import.meta.dir, "..", "src", "liate.ts").replace(/\\/g, "/")}";
export default class FlowEvalDemo extends liate {
  llm = "sarvam/sarvam-105b";
  agent = {
    name: "flow-eval-demo",
    dag: new DAG()
      .node("a", Step.tool("a", "math", { expression: "{{input}}" }))
      .node("b", Step.fn("b", (ctx: any) => "SUM:" + ctx.nodes.a.text), { dependsOn: ["a"] })
  };
  tools = ["builtin:math"];
}
`,
      "utf-8"
    );

    try {
      // 1. Scorer spec parser rejects unknown scorers loudly
      expect(() => resolveEvalScorer("not_a_real_scorer")).toThrow();
      const parsedCases = buildEvalCasesFromSpecs([
        { input: "12+8", expected: "20", scorers: ["contains", { type: "latencyBudget", maxMs: 5000 }] }
      ]);
      expect(parsedCases.length).toBe(1);

      // 2. GET /flows/data inspects Kahn DAG waves directly from agent path
      const flowDataRes = await app.request(`/flows/data?path=${encodeURIComponent(agentFile)}`);
      expect(flowDataRes.status).toBe(200);
      const flowData = await flowDataRes.json() as any;
      expect(flowData.success).toBe(true);
      expect(flowData.agentName).toBe("flow-eval-demo");
      expect(flowData.dagWaves).toEqual([["a"], ["b"]]);

      // 3. POST /evals/run validates bad payloads and runs real local DAG eval cleanly
      const badEvalRes = await app.request("/evals/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cases: [] })
      });
      expect(badEvalRes.status).toBe(400);

      const evalRunRes = await app.request("/evals/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: agentFile,
          suiteName: "Flow Math Eval",
          concurrency: 1,
          minPassRate: 1.0,
          cases: [
            {
              id: "c_math",
              name: "Compute 12+8 via DAG",
              input: "12+8",
              expected: "20",
              scorers: ["contains", { type: "latencyBudget", maxMs: 5000 }]
            }
          ]
        })
      });
      expect(evalRunRes.status).toBe(200);
      const evalBody = await evalRunRes.json() as any;
      expect(evalBody.success).toBe(true);
      expect(evalBody.report.passedThreshold).toBe(true);
      expect(evalBody.report.passedCases).toBe(1);
      expect(evalBody.markdown).toContain("Flow Math Eval");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("verifies Fastly WASM edge runtime (wasm.ts), resilientFetch retries, and API tool presets", async () => {
    const tmpEdgeOut = mkdtempSync(join(tmpdir(), "liate-wasm-build-"));
    const prevFetch = globalThis.fetch;

    try {
      // 1. Verify pure Web-Standard browser/WASM bundle succeeds with zero node:* imports
      const edgeBuild = await Bun.build({
        entrypoints: [resolve(import.meta.dir, "..", "src", "runtime", "wasm.ts")],
        target: "browser",
        outdir: tmpEdgeOut
      });
      expect(edgeBuild.success).toBe(true);

      // 2. Verify API Tool Preset registry + strict error on unknown api:<name>
      clearApiToolPresets();
      registerApiToolPreset({
        type: "api",
        name: "weather_svc",
        method: "GET",
        url: "https://api.example.com/weather?city={city}"
      });
      expect(listApiToolPresets()).toContain("weather_svc");
      const resolvedPresetTools = await ToolRegistry.resolveTools(["api:weather_svc"]);
      expect(resolvedPresetTools).toHaveLength(1);
      expect(resolvedPresetTools[0]!.name).toBe("weather_svc");

      await expect(ToolRegistry.resolveTools(["api:unknown_preset"])).rejects.toThrow("not registered");

      // 3. Verify resilientFetch retries transient 503 and recovers cleanly
      let attempts = 0;
      (globalThis as any).fetch = async () => {
        attempts++;
        if (attempts === 1) {
          return new Response("upstream busy", { status: 503 });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      };
      const recovered = await resilientFetch("https://example.invalid/ping", {}, { retries: 2, baseDelayMs: 5, maxDelayMs: 10 });
      expect(recovered.status).toBe(200);
      expect(attempts).toBe(2);

      // 4. Verify Fastly WASM / Edge runtime endpoints & tool loop
      let llmTurn = 0;
      (globalThis as any).fetch = async () => {
        llmTurn++;
        if (llmTurn === 1) {
          return new Response(
            JSON.stringify({
              model: "sarvam-105b",
              choices: [
                {
                  message: {
                    content: "",
                    tool_calls: [
                      { id: "tc_edge_1", type: "function", function: { name: "math", arguments: "{\"expression\":\"8*7\"}" } }
                    ]
                  }
                }
              ]
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            model: "sarvam-105b",
            choices: [{ message: { content: "56" } }]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      };

      const edgeApp = createEdgeApp({
        defaultSpec: {
          llm: "sarvam/sarvam-105b",
          agent: { name: "edge-wasm-agent", intent: "Fastly edge calculator" },
          tools: ["builtin:math"]
        }
      });

      const healthRes = await edgeApp.fetch(new Request("http://edge.local/health"));
      expect(healthRes.status).toBe(200);
      expect(((await healthRes.json()) as any).runtime).toBe("edge-wasm");

      const cardRes = await edgeApp.fetch(new Request("http://edge.local/.well-known/agent-card.json"));
      expect(cardRes.status).toBe(200);
      expect(((await cardRes.json()) as any).name).toBe("edge-wasm-agent");

      const edgeSchemaRes = await edgeApp.fetch(new Request("http://edge.local/schema"));
      expect(edgeSchemaRes.status).toBe(200);
      const edgeSchemaJson = (await edgeSchemaRes.json()) as any;
      expect(edgeSchemaJson.properties.llm).toBeDefined();

      const edgeOapiRes = await edgeApp.fetch(new Request("http://edge.local/openapi.json"));
      expect(edgeOapiRes.status).toBe(200);
      const edgeOapi = (await edgeOapiRes.json()) as any;
      expect(edgeOapi.openapi).toBe("3.1.0");
      expect(edgeOapi.paths["/run"]).toBeDefined();
      expect(edgeOapi.paths["/dag/resume"]).toBeUndefined();

      const fullSchemaRes = await app.fetch(new Request("http://localhost:7071/schema"));
      expect(fullSchemaRes.status).toBe(200);
      expect(((await fullSchemaRes.json()) as any).$schema).toBe("https://json-schema.org/draft/2020-12/schema");

      const fullOapiRes = await app.fetch(new Request("http://localhost:7071/openapi.json"));
      expect(fullOapiRes.status).toBe(200);
      const fullOapi = (await fullOapiRes.json()) as any;
      expect(fullOapi.openapi).toBe("3.1.0");
      expect(fullOapi.paths["/dag/resume"]).toBeDefined();
      expect(fullOapi.paths["/a2a"]).toBeDefined();

      const strictErrRes = await edgeApp.fetch(
        new Request("http://edge.local/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ input: "hi", spec: { agent: { name: "no-model" } } })
        })
      );
      expect(strictErrRes.status).toBe(500);

      const runRes = await edgeApp.fetch(
        new Request("http://edge.local/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ input: "Compute 8*7", keys: { SARVAM_API_KEY: "test_key_123456" } })
        })
      );
      expect(runRes.status).toBe(200);
      const runJson = (await runRes.json()) as any;
      expect(runJson.success).toBe(true);
      expect(runJson.output).toBe("56");
      expect(runJson.steps[0].toolCalls[0].name).toBe("math");
    } finally {
      globalThis.fetch = prevFetch;
      clearApiToolPresets();
      rmSync(tmpEdgeOut, { recursive: true, force: true });
    }
  });
});
