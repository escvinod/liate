import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AUM,
  Agent,
  AgentLogger,
  MultiAgent,
  MultiAgentRunner,
  Step,
  Team,
  Workflow,
  liate
} from "../src/liate";
import { listLocalHubAgents } from "../src/cli/resolver";
import { app } from "../src/runtime/hono";

describe("MultiAgent OOP Orchestration (TS Backend Layer)", () => {
  it("executes supervisor mode with tool-calling delegation, shared blackboard, upstream strip, and redacted Layer [E] logs", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "liate-team-logs-"));
    const teamSecret = "sk_team_top_secret_556677";
    const origFetch = globalThis.fetch;
    const capturedPayloads: Record<string, any>[] = [];
    let fetchTurn = 0;

    (globalThis as any).fetch = async (_url: string, init: any) => {
      const body = JSON.parse(String(init?.body || "{}"));
      capturedPayloads.push(body);
      fetchTurn++;

      // Turn 1: Supervisor calls update_blackboard + delegate_to_researcher
      if (fetchTurn === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "",
                  tool_calls: [
                    {
                      id: "tc_bb_1",
                      type: "function",
                      function: {
                        name: "update_blackboard",
                        arguments: JSON.stringify({ patch: { priority: "P0" } })
                      }
                    },
                    {
                      id: "tc_del_1",
                      type: "function",
                      function: {
                        name: "delegate_to_researcher",
                        arguments: JSON.stringify({ task: "Gather ARR stats", statePatch: { topic: "ARR" } })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      // Turn 2: Researcher specialist response (subsumes mock tool result -> plain reply)
      if (fetchTurn === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: `ARR +28% YoY (token=${teamSecret})` },
                finish_reason: "stop"
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      // Turn 3: Supervisor synthesizes delegated specialist output + calls delegate_to_writer
      if (fetchTurn === 3) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "",
                  tool_calls: [
                    {
                      id: "tc_del_2",
                      type: "function",
                      function: {
                        name: "delegate_to_writer",
                        arguments: JSON.stringify({ task: "Write executive summary" })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      // Turn 4: Writer specialist finishes
      if (fetchTurn === 4) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "Executive Brief: ARR grew +28% YoY [P0]" }, finish_reason: "stop" }]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      // Turn 5: Supervisor returns final answer
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Final Report Ready: ARR grew +28% YoY [P0]" }, finish_reason: "stop" }]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    try {
      class Researcher extends liate {
        llm = "sarvam/sarvam-105b";
        agent = { name: "researcher", intent: "Extract growth metrics" };
      }

      class Writer extends liate {
        llm = "sarvam/sarvam-105b";
        agent = { name: "writer", intent: "Draft executive brief" };
      }

      class SupervisorAgent extends liate {
        llm = "sarvam/sarvam-105b";
        agent = {
          name: "brief-supervisor-team",
          team: MultiAgent.supervisor({
            name: "brief-supervisor-team",
            agents: {
              researcher: new Researcher(),
              writer: Writer // class constructor shorthand
            },
            roles: {
              researcher: { role: "analyst", intent: "Extract metrics" },
              writer: { role: "writer", intent: "Draft executive brief" }
            }
          })
        };
        environment = {
          TEAM_API_SECRET: teamSecret,
          logs: { target: tmpDir, level: "debug" }
        };
      }

      const boss = new SupervisorAgent();
      const res: any = await boss.run("Create Q4 executive brief", { apiKey: "mock-key" });

      expect(res.finishReason).toBe("stop");
      expect(res.mode).toBe("supervisor");
      expect(res.handoffChain).toEqual(["researcher", "writer"]);
      expect(res.blackboard.state.priority).toBe("P0");
      expect(res.blackboard.state.topic).toBe("ARR");
      expect(res.text).toContain("Final Report Ready");
      expect(res.turns.length).toBe(3); // researcher, writer, supervisor

      // Upstream HTTP payloads must strip internal Liate routing/team keys
      for (const payload of capturedPayloads) {
        expect(payload.bypassTeam).toBeUndefined();
        expect(payload.team).toBeUndefined();
      }

      // Audit logs captured team events & masked secrets
      const logger = new AgentLogger({ target: tmpDir });
      const events = logger.query({ agentName: "brief-supervisor-team" }).map((e) => e.event);
      expect(events).toContain("team.start");
      expect(events).toContain("team.turn");
      expect(events).toContain("team.end");
      const logFile = logger.getLogFilePath("brief-supervisor-team")!;
      const logDisk = readFileSync(logFile, "utf-8");
      expect(logDisk).not.toContain(teamSecret);

      // Serialization check strips live instances cleanly
      const jsonMod = boss.toModule();
      expect(() => JSON.stringify(jsonMod)).not.toThrow();
    } finally {
      globalThis.fetch = origFetch;
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("executes handoff peer transfers with Agent tool calls and enforces maxHandoffs loop guard", async () => {
    const origFetch = globalThis.fetch;
    let calls = 0;
    (globalThis as any).fetch = async () => {
      calls++;
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "",
                  tool_calls: [
                    {
                      id: "tc_ho_1",
                      type: "function",
                      function: {
                        name: "handoff_to_billing",
                        arguments: JSON.stringify({
                          reason: "Requires invoice verification",
                          context: "Check TXN-901",
                          statePatch: { triaged: true }
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Handing off TXN-901 to billing" }, finish_reason: "stop" }]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    try {
      const triageAgent = new Agent({
        name: "triage",
        model: "sarvam/sarvam-105b",
        apiKey: "test-key"
      });

      const billingFn = (_prompt: string, ctx: any) => ({
        text: `Billing validated (triaged=${ctx.blackboard.state.triaged})`,
        handoffTo: "refunds",
        reason: "Approve payout",
        state: { amountOk: true }
      });

      const refundsFn = (_prompt: string, ctx: any) =>
        `Refund Issued: amountOk=${ctx.blackboard.state.amountOk}`;

      const team = Team.handoff({
        name: "billing-support",
        entry: "triage",
        agents: {
          triage: triageAgent,
          billing: billingFn,
          refunds: refundsFn
        },
        maxHandoffs: 5
      });

      const out = await team.run("Refund TXN-901");
      expect(out.mode).toBe("handoff");
      expect(out.handoffChain).toEqual(["triage", "billing", "refunds"]);
      expect(out.text).toBe("Refund Issued: amountOk=true");

      // Ping-pong cycle fails strictly at maxHandoffs
      const pingPong = MultiAgent.handoff({
        entry: "alpha",
        maxHandoffs: 2,
        agents: {
          alpha: () => ({ text: "-> beta", handoffTo: "beta" }),
          beta: () => ({ text: "-> alpha", handoffTo: "alpha" })
        }
      });
      await expect(pingPong.run("cycle")).rejects.toThrow("exceeded maxHandoffs (2)");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("supports swarm (round-robin consensus & moderator routing), broadcast concurrency, pipeline, AUM validation, and POST /run", async () => {
    // 1. Round-robin swarm + consensus + synthesizer
    const rrSwarm = MultiAgent.swarm({
      name: "rr-swarm",
      strategy: "round-robin",
      maxRounds: 4,
      agents: {
        proposer: (_p, ctx) => ({ text: `draft-r${ctx.round}`, state: { roundsRun: ctx.round } }),
        reviewer: (_p, ctx) =>
          ctx.round === 2
            ? { text: "Approved cleanly", data: { consensus: true } }
            : { text: "Needs revision" }
      },
      synthesizer: (_p, ctx) => `SwarmMerged(turns=${ctx.blackboard.messages.length},r=${ctx.blackboard.state.roundsRun})`
    });
    const rrRes = await rrSwarm.run("Draft RFC");
    expect(rrRes.mode).toBe("swarm");
    expect(rrRes.blackboard.state.roundsRun).toBe(2);
    expect(rrRes.text).toBe("SwarmMerged(turns=4,r=2)");

    // 2. Moderator-driven swarm
    let modStep = 0;
    const modSwarm = MultiAgent.swarm({
      name: "mod-swarm",
      strategy: "moderator",
      maxTurns: 4,
      moderator: () => {
        modStep++;
        if (modStep === 1) {
          return JSON.stringify({ next: "sec", instruction: "Run security audit", done: false });
        }
        return JSON.stringify({ done: true, finalAnswer: "Security Gate Passed" });
      },
      agents: {
        sec: () => ({ text: "0 CVEs", state: { cves: 0 } }),
        ops: () => "Deployed"
      }
    });
    const modRes = await modSwarm.run("Ship release");
    expect(modRes.text).toBe("Security Gate Passed");
    expect(modRes.handoffChain).toEqual(["sec"]);
    expect(modRes.blackboard.state.cves).toBe(0);

    // 3. Concurrent broadcast + synthesizer
    const panel = MultiAgent.broadcast({
      name: "risk-panel",
      maxConcurrency: 2,
      agents: {
        legal: (p) => ({ text: `legal:${p}`, state: { legal: "green" } }),
        fin: (p) => ({ text: `fin:${p}`, state: { fin: "green" } }),
        sec: (p) => `sec:${p}`
      },
      synthesizer: (_p, ctx) =>
        `Panel[${Object.keys(ctx.outputs).sort().join(",")}]|${ctx.blackboard.state.legal}|${ctx.blackboard.state.fin}`
    });
    const panelRes = await panel.run("Approve vendor");
    expect(panelRes.mode).toBe("broadcast");
    expect(panelRes.text).toBe("Panel[fin,legal,sec]|green|green");

    // 4. Deterministic pipeline with mixed Agent (Workflow) + callable + AUM & Hono POST /run
    const stage1Agent = new Agent({
      name: "normalizer",
      model: "sarvam/sarvam-105b",
      workflow: new Workflow().add(Step.fn("norm", (ctx) => ctx.input.trim().toUpperCase()))
    });
    const pipelineTeam = MultiAgent.pipeline(["stage1", "stage2"], {
      stage1: stage1Agent,
      stage2: (_p, ctx) => `PIPE:${ctx.outputs.stage1.text}`
    });
    const runnerOut = await MultiAgentRunner.execute(pipelineTeam, "  multi agent  ");
    expect(runnerOut.mode).toBe("pipeline");
    expect(runnerOut.text).toBe("PIPE:MULTI AGENT");

    // Parent liate.runTeam() + liate.from() with live MultiAgent
    const hostAgent = new Agent({
      name: "host-pipe",
      model: "sarvam/sarvam-105b",
      team: pipelineTeam
    });
    const teamRunRes = await hostAgent.runTeam("  via runTeam  ");
    expect(teamRunRes.text).toBe("PIPE:VIA RUNTEAM");

    const fromLiveTeam = liate.from({
      llm: "sarvam/sarvam-105b",
      agent: { name: "from-live-team", team: pipelineTeam }
    });
    const fromRunRes = await fromLiveTeam.run("  via from  ");
    expect(fromRunRes.text).toBe("PIPE:VIA FROM");

    // AUM.parse validation checks
    expect(() =>
      AUM.parse({
        llm: "sarvam/sarvam-105b",
        agent: {
          name: "bad-team",
          team: { mode: "handoff", agents: { a: { agent: "a" } }, entry: "missing" }
        }
      })
    ).toThrow("Entry agent 'missing' does not exist");

    // Hono POST /run executes declarative JSON MultiAgent broadcast over HTTP cleanly
    const httpRes = await app.request("/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "HTTP check",
        module: {
          llm: "sarvam/sarvam-105b",
          agent: {
            name: "http-team",
            team: {
              name: "http-team",
              mode: "pipeline",
              order: ["s1", "s2"],
              agents: {
                s1: {
                  llm: "sarvam/sarvam-105b",
                  agent: { name: "s1", workflow: [{ id: "sl", type: "sleep", sleepMs: 1 }] }
                },
                s2: {
                  llm: "sarvam/sarvam-105b",
                  agent: { name: "s2", workflow: [{ id: "sl2", type: "sleep", sleepMs: 1 }] }
                }
              }
            }
          }
        }
      })
    });
    expect(httpRes.status).toBe(200);
    const httpJson: any = await httpRes.json();
    expect(httpJson.mode).toBe("pipeline");
    expect(httpJson.turns).toHaveLength(2);
  });

  it("validates hub/agents/multi-agent agent.ts OOP classes and agent.json AUM config", async () => {
    const hubAgents = listLocalHubAgents();
    const multiHub = hubAgents.find((h) => h.id === "multi-agent");
    expect(multiHub).toBeDefined();
    expect(multiHub?.model).toBe("sarvam/sarvam-105b");

    const repoRoot = resolve(import.meta.dir, "../../..");
    const parsedHubJson = AUM.parse(readFileSync(join(repoRoot, "hub", "agents", "multi-agent", "agent.json"), "utf-8"));
    expect((parsedHubJson.A as any).name).toBe("multi-agent");
    expect((parsedHubJson.A as any).team.mode).toBe("supervisor");

    const {
      default: DefaultTeamClass,
      SarvamMultiAgentTeam,
      CodebaseInspectorAgent,
      SpecValidatorAgent,
      TechnicalBriefWriterAgent,
      buildMultiAgentPipeline
    } = await import("../../../hub/agents/multi-agent/agent");

    expect(DefaultTeamClass).toBe(SarvamMultiAgentTeam);
    const coordinator = new SarvamMultiAgentTeam();
    const mod = coordinator.toModule();
    expect((mod.A as any).name).toBe("multi-agent");
    expect((mod.A as any).team.mode).toBe("supervisor");
    expect(Object.keys((mod.A as any).team.agents)).toEqual(["inspector", "validator", "writer"]);
    expect(new CodebaseInspectorAgent().toModule().L).toBe("sarvam/sarvam-105b");
    expect(new CodebaseInspectorAgent().toModule().T).toEqual(["builtin:fs"]);
    expect(new SpecValidatorAgent().toModule().L).toBe("sarvam/sarvam-105b");
    expect(new TechnicalBriefWriterAgent().toModule().L).toBe("sarvam/sarvam-105b");
    expect(buildMultiAgentPipeline().toJSON().mode).toBe("pipeline");
  });
});
