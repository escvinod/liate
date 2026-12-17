import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
  AUM,
  Agent,
  CheckpointStore,
  DAG,
  DurableRunStore,
  END,
  Graph,
  LLMRouter,
  Plan,
  Step,
  Workflow,
  liate
} from "../src/liate";
import { resolveDefaultCheckpointDir } from "../src/layers/agent/checkpoint/store";
import { app, resolveRuntimeDurableTarget } from "../src/runtime/hono";

describe("OOP Orchestration: Step, Workflow, Graph & Plan (L·I·A·T·E)", () => {
  it("supports OOP Step subclasses, Workflow fluent builder, and declarative string conditions inside class extends liate", async () => {
    class CleanInputStep extends Step {
      id = "clean";
      async run(ctx: any) {
        return { text: ctx.input.trim().toUpperCase(), data: { score: 9 } };
      }
    }

    const wf = new Workflow()
      .add(new CleanInputStep())
      .tool("tag_step", "tagger", { text: "{{steps.clean.text}}" })
      .branch("check_score", "{{steps.clean.data.score}} >= 8", {
        true: [
          Step.fn("accept", (ctx) => `PASS:${ctx.steps.tag_step.text}`)
        ],
        false: [
          Step.fn("reject", () => "FAIL")
        ]
      });

    class PipelineAgent extends liate {
      L = "sarvam/sarvam-105b";
      A = {
        name: "oop-step-workflow",
        workflow: wf
      };
      T = [
        {
          name: "tagger",
          description: "Tag normalized value",
          parameters: { type: "object", properties: { text: { type: "string" } } },
          execute: async ({ text }: any) => `[${text}]`
        }
      ];
    }

    const agent = new PipelineAgent();
    const res = await agent.run("  openliate  ");
    expect(res.finishReason).toBe("stop");
    expect(res.text).toBe("PASS:[OPENLIATE]");

    // Verify AUM.parse accepts declarative JSON workflow + string `contains` condition
    const jsonParsed = AUM.parse({
      L: "sarvam/sarvam-105b",
      A: {
        name: "json-wf",
        workflow: [
          { id: "init", type: "sleep", sleepMs: 1 },
          {
            id: "route",
            type: "branch",
            condition: "{{input}} contains urgent",
            cases: {
              true: [{ id: "fast", type: "sleep", sleepMs: 1 }]
            }
          }
        ]
      }
    });
    expect(jsonParsed.A.workflow?.length).toBe(2);
  });

  it("executes cyclic Graph with conditional edges, shared state, maxIterations guard, and per-visit durable resume", async () => {
    const store = new DurableRunStore(":memory:");
    let draftCalls = 0;
    let shouldCrashSecondDraft = true;

    const cyclicGraph = new Graph({ entry: "draft", maxIterations: 10 })
      .node("draft", Step.fn("draft", (ctx) => {
        draftCalls++;
        if (draftCalls === 2 && shouldCrashSecondDraft) {
          shouldCrashSecondDraft = false;
          throw new Error("Simulated crash on loop cycle 2");
        }
        const nextCount = Number(ctx.state.attempts || 0) + 1;
        return {
          text: `draft_v${nextCount}`,
          data: { attempt: nextCount },
          state: { attempts: nextCount }
        };
      }))
      .node("review", Step.fn("review", (ctx) => ({
        text: ctx.state.attempts >= 3 ? "APPROVED" : "REVISE"
      })))
      .node("finalize", Step.fn("finalize", (ctx) => `FINAL:${ctx.nodes.draft.text}`))
      .edge("draft", "review")
      .conditionalEdge("review", "{{prev}} contains APPROVED", {
        true: "finalize",
        false: "draft"
      })
      .edge("finalize", END);

    class CyclicGraphAgent extends liate {
      L = "sarvam/sarvam-105b";
      A = {
        name: "cyclic-graph-agent",
        durable: ":memory:",
        graph: cyclicGraph
      };
    }

    const agent = new CyclicGraphAgent();
    const runner = await agent.getRunner();
    (runner as any).durableStore = store;

    let crashed = false;
    try {
      await agent.runGraph("spec", { durable: true, runId: "graph_run_1" });
    } catch (err: any) {
      crashed = true;
      expect(err.message).toContain("Simulated crash on loop cycle 2");
    }
    expect(crashed).toBe(true);
    expect(draftCalls).toBe(2);

    const resumed = await agent.resumeGraph("graph_run_1");
    expect(resumed.finishReason).toBe("stop");
    expect(resumed.text).toBe("FINAL:draft_v3");
    expect(resumed.visitedNodes).toEqual([
      "draft",
      "review",
      "draft",
      "review",
      "draft",
      "review",
      "finalize"
    ]);
    // Visit #1 of draft (and review #1) were NOT re-executed on resume; only remaining visits ran
    expect(draftCalls).toBe(4); // 1 (ok) + 1 (crash) + 1 (resume draft v2) + 1 (draft v3)
    store.close();

    // Infinite loop protection check
    const infiniteGraph = new Graph({ entry: "ping", maxIterations: 3 })
      .node("ping", () => "pong")
      .edge("ping", "ping");
    const guardAgent = new Agent({ name: "loop-guard", model: "sarvam/sarvam-105b", graph: infiniteGraph });
    await expect(guardAgent.run("loop")).rejects.toThrow("exceeded maxIterations (3)");
  });

  it("supports Plan generation, HITL Plan approval checkpointing, and automatic replanning on step failure", async () => {
    const origChat = LLMRouter.chat;
    let planRequests = 0;

    (LLMRouter as any).chat = async (messages: any[]) => {
      planRequests++;
      const userPrompt = String(messages[messages.length - 1]?.content || "");
      if (userPrompt.includes("RECOVERY REPLAN")) {
        return {
          text: JSON.stringify({
            steps: [
              { id: "recover_1", type: "tool", tool: "safe_lookup", args: { q: "{{input}}" } }
            ]
          })
        };
      }
      if (userPrompt.includes("Your previous output was invalid")) {
        return {
          text: JSON.stringify({
            steps: [
              { id: "s1", type: "tool", tool: "flaky_or_valid", args: { q: "{{input}}" } }
            ]
          })
        };
      }
      return {
        text: JSON.stringify({
          steps: [
            { id: "s1", type: "tool", tool: "flaky_or_valid", args: { q: "{{input}}" } },
            { id: "s2", type: "tool", tool: "nonexistent_tool", prompt: "Should trigger strict validation error" }
          ]
        })
      };
    };

    try {
      const ckptStore = new CheckpointStore();
      let failFirstTool = true;

      const agent = new Agent({
        name: "planner-agent",
        model: "sarvam/sarvam-105b",
        plan: Plan.auto({ maxPlanSteps: 4, replanOnFailure: true, requireApproval: true }),
        tools: [
          {
            name: "flaky_or_valid",
            description: "Primary tool",
            execute: async ({ q }) => {
              if (failFirstTool) {
                failFirstTool = false;
                throw new Error("Temporary upstream error");
              }
              return `ok:${q}`;
            }
          },
          {
            name: "safe_lookup",
            description: "Recovery tool",
            execute: async ({ q }) => `recovered:${q}`
          }
        ]
      });

      // 1. Unknown tool triggers strict 1-step self-repair instead of silently degrading to an 'agent' step
      const generated = await agent.plan("audit records");
      expect(generated.steps.length).toBe(1);
      expect(generated.steps[0].type).toBe("tool");
      expect(generated.steps[0].tool).toBe("flaky_or_valid");

      // 2. Run with requireApproval: true -> pauses for HITL plan approval
      const paused = await agent.run("audit records", { checkpointStore: ckptStore });
      expect(paused.finishReason).toBe("paused_for_approval");
      expect(paused.checkpointId).toBeDefined();

      // 3. Resume approval -> executes, fails first tool, triggers automatic replan -> executes safe_lookup!
      const resumed = await agent.resume(
        paused.checkpointId!,
        { approved: true },
        { checkpointStore: ckptStore }
      );
      expect(resumed.finishReason).toBe("stop");
      expect(resumed.text).toBe("recovered:audit records");
      expect(planRequests).toBe(5); // plan() (bad+repair) + run() (bad+repair) + recovery replan

      // 4. Persisting rejection when repair STILL produces an unknown tool
      (LLMRouter as any).chat = async () => ({
        text: JSON.stringify({
          steps: [{ id: "bad", type: "tool", tool: "unknown_tool_forever" }]
        })
      });
      await expect(agent.plan("fail strictly")).rejects.toThrow("is not registered in Layer [T]");
    } finally {
      (LLMRouter as any).chat = origChat;
    }
  });

  it("validates POST /graph/resume and POST /plan on Hono runtime", async () => {
    const graphRes = await app.request("/graph/resume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    expect(graphRes.status).toBe(400);

    const planRes = await app.request("/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    expect(planRes.status).toBe(400);
  });

  it("supports chained conditionalEdge fallthrough and AUM.parse(tsCodeString) with OOP builders", async () => {
    const routerGraph = new Graph({ entry: "classify" })
      .node("classify", (ctx) => ctx.input)
      .node("billing", () => "ROUTED:billing")
      .node("tech", () => "ROUTED:tech")
      .node("general", () => "ROUTED:general")
      .conditionalEdge("classify", "{{prev}} contains invoice", { true: "billing" })
      .conditionalEdge("classify", "{{prev}} contains bug", { true: "tech" })
      .edge("classify", "general");

    const agent = new Agent({ name: "multi-branch-graph", model: "sarvam/sarvam-105b", graph: routerGraph });
    expect((await agent.run("my invoice failed")).text).toBe("ROUTED:billing");
    expect((await agent.run("found a crash bug")).text).toBe("ROUTED:tech");
    expect((await agent.run("just saying hello")).text).toBe("ROUTED:general");

    const tsCode = `
      import { liate, Step, Workflow, Graph, Plan, END } from "@openliate/liate";
      export class StringParsedAgent extends liate {
        L = "sarvam/sarvam-105b";
        A = {
          name: "string-parsed",
          plan: Plan.auto({ maxPlanSteps: 4 }),
          workflow: new Workflow().add(Step.tool("t1", "math", { expression: "1+1" })),
          graph: new Graph({ entry: "start" }).node("start", "Go").edge("start", END)
        };
      }
    `;
    const parsed = AUM.parse(tsCode);
    expect(parsed.A.name).toBe("string-parsed");
    expect((parsed.A.plan as any).maxPlanSteps).toBe(4);
    expect(parsed.A.workflow?.length).toBe(1);
    expect((parsed.A.graph as any).entry).toBe("start");
  });

  it("strips orchestration-only flags before calling upstream LLM HTTP APIs", async () => {
    const origFetch = globalThis.fetch;
    let capturedBody: Record<string, any> = {};
    (globalThis as any).fetch = async (_url: string, init: any) => {
      capturedBody = JSON.parse(String(init?.body || "{}"));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          model: "sarvam-105b"
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    try {
      const agent = new Agent({
        name: "strip-flags-agent",
        model: "sarvam/sarvam-105b",
        apiKey: "test-key",
        graph: new Graph({ entry: "only" }).node("only", Step.agent("only", "Say ok"))
      });
      const res = await agent.run("hi");
      expect(res.text).toBe("ok");
      expect(capturedBody.bypassGraph).toBeUndefined();
      expect(capturedBody.bypassWorkflow).toBeUndefined();
      expect(capturedBody.bypassPlan).toBeUndefined();
      expect(capturedBody.planApproved).toBeUndefined();
      expect(capturedBody.graph).toBeUndefined();
      expect(capturedBody.plan).toBeUndefined();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("persists HITL checkpoints & workflow sharedState to disk across fresh agent instances", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "liate-robust-"));
    const dbPath = join(tmpDir, "durable.db");
    const origChat = LLMRouter.chat;

    (LLMRouter as any).chat = async () => ({
      model: "test-model",
      text: JSON.stringify({
        steps: [{ id: "step_echo", type: "tool", tool: "echo_val", args: { val: "{{input}}" } }]
      })
    });

    try {
      class DurablePlanAgent extends liate {
        L = "sarvam/sarvam-105b";
        A = {
          name: "durable-hitl-plan",
          durable: dbPath,
          plan: Plan.auto({ requireApproval: true, maxPlanSteps: 3 })
        };
        T = [
          {
            name: "echo_val",
            description: "Echo input",
            execute: async ({ val }: any) => `ECHO:${val}`
          }
        ];
      }

      // 1. Run with first instance -> pauses on disk automatically without custom checkpointStore
      const a1 = new DurablePlanAgent();
      const paused = await a1.run("persist-me");
      expect(paused.finishReason).toBe("paused_for_approval");
      expect(paused.checkpointId).toBeDefined();
      await a1.close();

      // 2. Brand-new instance resumes from the same disk checkpoint automatically
      const a2 = new DurablePlanAgent();
      const resumed = await a2.resume(paused.checkpointId!, { approved: true });
      expect(resumed.finishReason).toBe("stop");
      expect(resumed.text).toBe("ECHO:persist-me");
      await a2.close();

      // 3. Verify SQLite Workflow sharedState recovery across crash + resume
      let crashOnce = true;
      class DurableStateWfAgent extends liate {
        L = "sarvam/sarvam-105b";
        A = {
          name: "durable-wf-state",
          durable: dbPath,
          workflow: new Workflow()
            .fn("s1", () => ({ text: "ok1", state: { token: "xyz-789" } }))
            .fn("s2", (ctx) => {
              if (crashOnce) {
                crashOnce = false;
                throw new Error("Simulated mid-workflow crash");
              }
              return `TOKEN:${ctx.state.token}`;
            })
        };
      }

      const w1 = new DurableStateWfAgent();
      await expect(w1.run("init", { durable: true, runId: "wf_state_1" })).rejects.toThrow("Simulated mid-workflow crash");
      await w1.close();

      const w2 = new DurableStateWfAgent();
      const wfResumed = await w2.resumeWorkflow("wf_state_1");
      expect(wfResumed.finishReason).toBe("stop");
      expect(wfResumed.text).toBe("TOKEN:xyz-789");
      await w2.close();
    } finally {
      (LLMRouter as any).chat = origChat;
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("isolates parallel branch prev, repairs invalid planner JSON, preserves partial outputs on replan, and rejects broken graph edges", async () => {
    // 1. Parallel branch prev isolation + per-branch output lookup
    const parAgent = new Agent({
      name: "parallel-isolation",
      model: "sarvam/sarvam-105b",
      workflow: new Workflow()
        .fn("seed", () => "SEED_VAL")
        .parallel("fanout", [
          Step.branch("b_left", "{{prev}} == SEED_VAL", {
            true: [Step.fn("inner_l", (ctx) => `L:${ctx.prev}`)]
          }),
          Step.fn("b_right", (ctx) => `R:${ctx.prev}`)
        ])
        .fn("join", (ctx) => `${ctx.steps.b_left.text}|${ctx.steps.b_right.text}`)
    });
    const parRes = await parAgent.run("start");
    expect(parRes.text).toBe("L:SEED_VAL|R:SEED_VAL");

    // 2. AUM graph validation rejects broken targets upfront
    expect(() =>
      AUM.parse({
        L: "sarvam/sarvam-105b",
        A: {
          name: "bad-graph",
          graph: new Graph({ entry: "a" }).node("a", () => "ok").edge("a", "missing_node")
        }
      })
    ).toThrow("Target node 'missing_node' does not exist");

    // 3. Planner 1-step JSON self-repair + non-durable partial outputs passed to replanning
    const origChat = LLMRouter.chat;
    let chatCalls = 0;
    let sawPartialInReplan = false;
    (LLMRouter as any).chat = async (messages: any[]) => {
      chatCalls++;
      const last = String(messages[messages.length - 1]?.content || "");
      if (chatCalls === 1) {
        return { text: "Sure! Here is your plan without JSON formatting." }; // triggers 1-step self-repair
      }
      if (last.includes("Your previous output was invalid")) {
        return {
          text: JSON.stringify({
            steps: [
              { id: "ok_step", type: "tool", tool: "ok_tool", args: { v: "{{input}}" } },
              { id: "bad_step", type: "tool", tool: "fail_tool", args: { v: "{{prev}}" } }
            ]
          })
        };
      }
      if (last.includes("RECOVERY REPLAN")) {
        sawPartialInReplan = last.includes("DONE:hello");
        return {
          text: JSON.stringify({
            steps: [{ id: "rec_step", type: "tool", tool: "ok_tool", args: { v: "recovered" } }]
          })
        };
      }
      return { text: "{\"steps\":[]}" };
    };

    try {
      const planAgent = new Agent({
        name: "repair-replan",
        model: "sarvam/sarvam-105b",
        plan: Plan.auto({ maxPlanSteps: 3, replanOnFailure: true }),
        tools: [
          {
            name: "ok_tool",
            description: "Succeeds",
            execute: async ({ v }: any) => `DONE:${v}`
          },
          {
            name: "fail_tool",
            description: "Fails once",
            execute: async () => {
              throw new Error("boom");
            }
          }
        ]
      });

      const res = await planAgent.run("hello");
      expect(res.text).toBe("DONE:recovered");
      expect(sawPartialInReplan).toBe(true);
      expect(chatCalls).toBe(3); // initial bad JSON -> self-repair JSON -> recovery replan

      // 4. Implicit [Previous Step Output] forwarding when downstream agent prompt omits {{prev}}
      let seenAgentPrompt = "";
      (LLMRouter as any).chat = async (messages: any[]) => {
        seenAgentPrompt = String(messages[messages.length - 1]?.content || "");
        return { text: "Summarized: 126" };
      };
      const implicitAgent = new Agent({
        name: "implicit-prev-agent",
        model: "sarvam/sarvam-105b",
        tools: [{ name: "produce", description: "Produce", execute: async () => "126" }],
        workflow: [
          { id: "calc", type: "tool", tool: "produce" },
          { id: "say", type: "agent", prompt: "State the exact number cleanly." }
        ]
      });
      const implicitRes = await implicitAgent.run("go");
      expect(implicitRes.text).toBe("Summarized: 126");
      expect(seenAgentPrompt).toContain("[Previous Step Output]:\n126");
    } finally {
      (LLMRouter as any).chat = origChat;
    }
  });

  it("persists default HITL checkpoints & Hono runtime stores on disk outside test mode even without A.durable", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "liate-default-disk-"));
    const lazyDir = join(tmpDir, "lazy-ckpts");

    try {
      // 1. Test environment stays in-memory and CheckpointStore does not mkdir before save()
      expect(resolveDefaultCheckpointDir()).toBeUndefined();
      expect(resolveRuntimeDurableTarget()).toBe(":memory:");
      const lazyStore = new CheckpointStore(lazyDir);
      expect(existsSync(lazyDir)).toBe(false);
      const saved = lazyStore.save({
        checkpointId: lazyStore.createId(),
        agentName: "lazy-test",
        step: 1,
        maxSteps: 3,
        model: "sarvam/sarvam-105b",
        systemInstruction: "test",
        messages: [],
        steps: [],
        pendingToolCalls: [],
        status: "paused",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      expect(existsSync(lazyDir)).toBe(true);
      expect(lazyStore.get(saved.checkpointId)?.status).toBe("paused");

      // 2. Real non-test Bun subprocesses automatically persist HITL checkpoints to .liate/checkpoints WITHOUT A.durable
      const srcPath = resolve(import.meta.dir, "..", "src", "liate.ts").replace(/\\/g, "/");
      const cleanEnv = { ...process.env };
      delete cleanEnv.NODE_ENV;
      delete cleanEnv.LIATE_CHECKPOINT_DIR;

      const script1 = `
        import { Agent, Plan } from "${srcPath}";
        const a = new Agent({
          name: "non-durable-cli-style",
          model: "sarvam/sarvam-105b",
          plan: new Plan("check", [{ id: "t1", type: "tool", tool: "ping" }], Plan.auto({ requireApproval: true })),
          tools: [{ name: "ping", description: "Ping", execute: async () => "PONG" }]
        });
        const paused = await a.run("check");
        console.log("CHK:" + paused.checkpointId);
      `;
      const p1 = spawnSync(process.execPath, ["-e", script1], { cwd: tmpDir, env: cleanEnv, encoding: "utf-8" });
      expect(p1.status).toBe(0);
      const chkMatch = (p1.stdout || "").match(/CHK:(chk_[a-z0-9-]+)/i);
      expect(chkMatch).not.toBeNull();
      const chkId = chkMatch![1];
      expect(existsSync(join(tmpDir, ".liate", "checkpoints", `${chkId}.json`))).toBe(true);

      const script2 = `
        import { Agent, Plan } from "${srcPath}";
        const a = new Agent({
          name: "non-durable-cli-style",
          model: "sarvam/sarvam-105b",
          plan: new Plan("check", [{ id: "t1", type: "tool", tool: "ping" }], Plan.auto({ requireApproval: true })),
          tools: [{ name: "ping", description: "Ping", execute: async () => "PONG" }]
        });
        const resumed = await a.resume("${chkId}", { approved: true });
        console.log("OUT:" + resumed.text);
      `;
      const p2 = spawnSync(process.execPath, ["-e", script2], { cwd: tmpDir, env: cleanEnv, encoding: "utf-8" });
      expect(p2.status).toBe(0);
      expect(p2.stdout).toContain("OUT:PONG");

      // 3. Real non-test runtime target resolves to disk `.liate/durable.db`
      const honoPath = resolve(import.meta.dir, "..", "src", "runtime", "hono.ts").replace(/\\/g, "/");
      const p3 = spawnSync(
        process.execPath,
        ["-e", `import { resolveRuntimeDurableTarget } from "${honoPath}"; console.log("TARGET:" + resolveRuntimeDurableTarget());`],
        { cwd: tmpDir, env: cleanEnv, encoding: "utf-8" }
      );
      expect(p3.status).toBe(0);
      expect(p3.stdout).toContain("TARGET:.liate/durable.db");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("executes OOP DAG in topological parallel waves, rejects cycles upfront, supports `when` skip, durable resume, and Hono POST /dag/resume", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "liate-dag-"));
    const dbPath = join(tmpDir, "dag-durable.db");
    const executionOrder: string[] = [];
    let crashMergeOnce = true;

    try {
      const diamondDag = new DAG()
        .node("ingest", Step.fn("ingest", (ctx) => {
          executionOrder.push("ingest");
          return { text: ctx.input.trim().toUpperCase(), state: { root: "yes" } };
        }))
        .node("left", Step.fn("left", async (ctx) => {
          await new Promise((r) => setTimeout(r, 15));
          executionOrder.push("left");
          return `L(${ctx.nodes.ingest.text})`;
        }), { dependsOn: "ingest" })
        .node("right", Step.fn("right", async (ctx) => {
          executionOrder.push("right");
          return `R(${ctx.nodes.ingest.text})`;
        }), { dependsOn: "ingest" })
        .node("optional_skip", Step.fn("optional_skip", () => {
          executionOrder.push("optional_skip");
          return "SHOULD_SKIP";
        }), { dependsOn: "ingest", when: "{{nodes.ingest.text}} contains NEVER_MATCH" })
        .node("merge", Step.fn("merge", (ctx) => {
          executionOrder.push("merge");
          if (crashMergeOnce) {
            crashMergeOnce = false;
            throw new Error("Simulated crash on DAG merge wave");
          }
          return `${ctx.nodes.left.text}+${ctx.nodes.right.text}|state=${ctx.state.root}`;
        }))
        .edge(["left", "right", "optional_skip"], "merge");

      expect(diamondDag.getWaves()).toEqual([
        ["ingest"],
        ["left", "right", "optional_skip"],
        ["merge"]
      ]);

      class DiamondDagAgent extends liate {
        L = "sarvam/sarvam-105b";
        A = {
          name: "diamond-dag-agent",
          durable: dbPath,
          dag: diamondDag
        };
      }

      const d1 = new DiamondDagAgent();
      await expect(d1.runDAG("hello", { durable: true, runId: "dag_run_1" })).rejects.toThrow("Simulated crash on DAG merge wave");
      await d1.close();

      // Resume: ingest, left, right, optional_skip MUST NOT re-execute!
      const d2 = new DiamondDagAgent();
      const resumed = await d2.resumeDAG("dag_run_1");
      await d2.close();

      expect(resumed.finishReason).toBe("stop");
      expect(resumed.text).toBe("L(HELLO)+R(HELLO)|state=yes");
      expect(resumed.skippedNodes).toContain("optional_skip");
      // Only 1 execution of ingest/left/right; merge ran twice (1 crash + 1 resumed)
      expect(executionOrder.filter((x) => x === "ingest").length).toBe(1);
      expect(executionOrder.filter((x) => x === "left").length).toBe(1);
      expect(executionOrder.filter((x) => x === "right").length).toBe(1);
      expect(executionOrder.filter((x) => x === "optional_skip").length).toBe(0);
      expect(executionOrder.filter((x) => x === "merge").length).toBe(2);

      // Strict cycle & self-loop rejection in DAG & AUM.parse
      expect(() =>
        AUM.parse({
          L: "sarvam/sarvam-105b",
          A: {
            name: "cyclic-dag-bad",
            dag: new DAG().node("a", () => "1").node("b", () => "2").edge("a", "b").edge("b", "a")
          }
        })
      ).toThrow("Cycle detected");

      expect(() =>
        new DAG().node("a", () => "1").edge("a", "a").validate()
      ).toThrow("Self-loop detected");

      // AUM.parse TS-string support for `new DAG()`
      const tsParsed = AUM.parse(`
        import { liate, DAG, Step } from "@openliate/liate";
        export class TsDagAgent extends liate {
          L = "sarvam/sarvam-105b";
          A = {
            name: "ts-dag",
            dag: new DAG({ maxConcurrency: 2 }).node("root", Step.tool("root", "math", { expression: "2+2" })).node("leaf", "Explain {{nodes.root.text}}", { dependsOn: "root" })
          };
        }
      `);
      expect((tsParsed.A.dag as any).maxConcurrency).toBe(2);

      // Hono POST /dag/resume validation
      const dagHttpRes = await app.request("/dag/resume", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
      expect(dagHttpRes.status).toBe(400);

      // Upstream HTTP body strips `bypassDAG` & `dag`
      const origFetch = globalThis.fetch;
      let captured: Record<string, any> = {};
      (globalThis as any).fetch = async (_u: string, init: any) => {
        captured = JSON.parse(String(init?.body || "{}"));
        return new Response(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      };
      try {
        const stripAgent = new Agent({
          name: "dag-strip",
          model: "sarvam/sarvam-105b",
          apiKey: "test-key",
          dag: new DAG().node("only", Step.agent("only", "Say ok"))
        });
        expect((await stripAgent.run("hi")).text).toBe("ok");
        expect(captured.bypassDAG).toBeUndefined();
        expect(captured.dag).toBeUndefined();
      } finally {
        globalThis.fetch = origFetch;
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects silent fallbacks: missing durable runIds, unmatched graph edges, unknown providers, and broken MCP servers", async () => {
    // 1. Explicit resumeWorkflow / resumeDAG / resumeGraph fail loudly when runId does not exist
    const durableAgent = new Agent({
      name: "strict-resume",
      model: "sarvam/sarvam-105b",
      durable: ":memory:",
      workflow: [Step.fn("s1", () => "ok")],
      dag: new DAG().node("d1", () => "ok"),
      graph: new Graph({ entry: "g1" }).node("g1", () => "ok")
    });
    await expect(durableAgent.resumeWorkflow("missing_wf_id")).rejects.toThrow("not found in DurableRunStore");
    await expect(durableAgent.resumeDAG("missing_dag_id")).rejects.toThrow("not found in DurableRunStore");
    await expect(durableAgent.resumeGraph("missing_graph_id")).rejects.toThrow("not found in DurableRunStore");
    await durableAgent.close();

    // 2. Graph rejects nodes whose outgoing conditional edge fails to match any route
    const badRouteGraph = new Graph({ entry: "check" })
      .node("check", () => "MAYBE")
      .node("yes", () => "YES")
      .conditionalEdge("check", "{{prev}}", { true: "yes" });
    const badRouteAgent = new Agent({ name: "strict-route", model: "sarvam/sarvam-105b", graph: badRouteGraph });
    await expect(badRouteAgent.run("test")).rejects.toThrow("No outgoing edge matched");

    // 3. Unknown provider, unprefixed unknown model, and missing provider API key never fall back across providers
    const { HubResolver, detectProviderFromModel, resolveProviderApiKey, ToolRegistry } = await import("../src/liate");
    expect(() => detectProviderFromModel("unprefixed-typo-model")).toThrow("Cannot infer provider");
    expect(() => HubResolver.loadLLM("nonexistent-provider")).toThrow("Unknown LLM provider");
    const prevOpenAi = process.env.OPENAI_API_KEY;
    const prevSarvam = process.env.SARVAM_API_KEY;
    delete process.env.CUSTOM_DEMO_API_KEY;
    process.env.OPENAI_API_KEY = "sk_should_not_leak";
    process.env.SARVAM_API_KEY = "sk_sarvam_should_not_leak";
    try {
      expect(resolveProviderApiKey("custom_demo")).toBeUndefined();
    } finally {
      if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAi;
      if (prevSarvam === undefined) delete process.env.SARVAM_API_KEY;
      else process.env.SARVAM_API_KEY = prevSarvam;
    }

    // 4. Failing MCP configuration throws instead of silently yielding zero tools
    await expect(
      ToolRegistry.resolveTools([{ command: "__nonexistent_mcp_binary_xyz__", args: [] }])
    ).rejects.toThrow("Stdio MCP discovery failed");
  });
});
