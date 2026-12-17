import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  AUM,
  Agent,
  FrameworkRegistry,
  FrameworkRunner,
  SkillResolver,
  liate,
  normalizeFrameworkConfig
} from "@/liate";
import { resolveAgent } from "@/cli/resolver";
import { getDefaultAgentPath } from "@/runtime/state";
import { app } from "@/runtime/hono";

describe("liate.json first-class resolution & discovery", () => {
  test("resolveAgent and liate.load prioritize liate.json in directories and hub", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liate-json-res-"));
    const prevCwd = process.cwd();
    try {
      const appDir = path.join(tmpRoot, "my-agent");
      fs.mkdirSync(appDir, { recursive: true });
      fs.writeFileSync(
        path.join(appDir, "agent.json"),
        JSON.stringify({ llm: "sarvam/sarvam-m", agent: { name: "legacy-agent" } }),
        "utf-8"
      );
      fs.writeFileSync(
        path.join(appDir, "liate.json"),
        JSON.stringify({
          llm: "sarvam/sarvam-m",
          agent: { name: "liate-first-agent", maxSteps: 3 },
          environment: {}
        }),
        "utf-8"
      );

      // 1. Directory argument prioritizes liate.json over agent.json
      const dirResolved = await resolveAgent(appDir);
      expect(dirResolved.sourceType).toBe("json");
      expect(dirResolved.sourcePath?.endsWith("liate.json")).toBe(true);
      expect((dirResolved.agent.toModule().A as any).name).toBe("liate-first-agent");

      // 2. liate.load picks liate.json inside directory
      const loaded = await liate.load(appDir);
      expect((loaded.toModule().A as any).name).toBe("liate-first-agent");

      // 3. CWD auto-discovery + runtime/state default path pick liate.json first
      process.chdir(appDir);
      const cwdResolved = await resolveAgent();
      expect(cwdResolved.sourcePath?.endsWith("liate.json")).toBe(true);
      expect(getDefaultAgentPath()).toBe("liate.json");
    } finally {
      process.chdir(prevCwd);
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test("SkillResolver updates liate.json automatically when present", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liate-skill-json-"));
    try {
      const specPath = path.join(tmpRoot, "liate.json");
      fs.writeFileSync(
        specPath,
        JSON.stringify({ llm: "sarvam/sarvam-m", agent: { name: "skill-holder" } }),
        "utf-8"
      );
      const origResolve = SkillResolver.resolve;
      SkillResolver.resolve = (async (slug: string) => ({
        slug,
        name: "demo-skill",
        description: "Demo",
        instructions: "# Demo Skill\nRun checks.",
        source: "skills.sh"
      })) as any;

      try {
        const res = await SkillResolver.add("vercel-labs/demo-skill", { cwd: tmpRoot });
        expect(res.updatedAgentJson).toBe(true);
        expect(res.updatedFile).toBe("liate.json");
        const updated = JSON.parse(fs.readFileSync(specPath, "utf-8"));
        expect(updated.agent.skills).toEqual(["vercel-labs/demo-skill"]);
      } finally {
        SkillResolver.resolve = origResolve;
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("Layer [A].framework universal adapter runtime", () => {
  test("AUM permits framework-only modules while keeping strict Layer [L] errors when framework is absent", () => {
    expect(() =>
      AUM.parse({ agent: { name: "no-llm-or-fw" } })
    ).toThrow("Invalid AUM Module");

    const parsed = AUM.parse({
      agent: {
        name: "mastra-wrapped",
        framework: { type: "mastra", module: "./weather.ts", export: "weatherAgent" }
      }
    });
    expect((parsed.A as any).name).toBe("mastra-wrapped");
    expect((parsed.A as any).framework.type).toBe("mastra");
  });

  test("normalizeFrameworkConfig parses shorthands safely including Windows paths", () => {
    expect(normalizeFrameworkConfig("mastra:./agents/a.ts#myAgent")).toEqual({
      type: "mastra",
      module: "./agents/a.ts",
      export: "myAgent"
    });
    expect(normalizeFrameworkConfig("crewai:./crew.py#research")).toEqual({
      type: "crewai",
      file: "./crew.py",
      export: "research"
    });
    expect(normalizeFrameworkConfig("https://agent.example.com/run")).toEqual({
      type: "http",
      url: "https://agent.example.com/run"
    });
    expect(normalizeFrameworkConfig("C:\\agents\\bot.py")).toEqual({
      type: "python",
      file: "C:\\agents\\bot.py"
    });
  });

  test("supports Mastra, Vercel AI SDK ToolLoopAgent, and LangGraph adapters via OOP and liate.json", async () => {
    // 1. Mastra-shaped instance (.generate(string) + .stream(string))
    class MastraHostedAgent extends liate {
      integration = { memory: ":memory:" };
      agent = {
        name: "mastra-oop",
        framework: {
          generate: async (prompt: string) => ({ text: `mastra:${prompt}` }),
          async *stream(prompt: string) {
            yield "mastra-stream:";
            yield prompt;
          }
        }
      };
    }
    const mastraAgent = new MastraHostedAgent();
    const mastraRes = await mastraAgent.run("check status");
    expect(mastraRes.text).toBe("mastra:check status");
    expect(mastraRes.model).toBe("framework:auto");

    const chunks: string[] = [];
    const mastraStreamRes = await mastraAgent.run("ping", {
      stream: true,
      onToken: (c) => chunks.push(c)
    });
    expect(mastraStreamRes.text).toBe("mastra-stream:ping");
    expect(chunks).toEqual(["mastra-stream:", "ping"]);

    // Session memory persists framework conversation turns cleanly
    const runner = await mastraAgent.getRunner();
    expect(runner.getMemory().getMessages().length).toBe(4);

    // 2. Vercel AI SDK ToolLoopAgent-shaped instance (.generate({ prompt }))
    let receivedShape: any;
    const toolLoopAgent = liate.from({
      agent: {
        name: "toolloop-oop",
        framework: {
          type: "ai-sdk",
          instance: {
            version: "agent-v1",
            tools: {},
            settings: {},
            generate: async (payload: { prompt: string }) => {
              receivedShape = payload;
              return { text: `toolloop:${payload.prompt}` };
            }
          }
        }
      }
    });
    const aiRes = await toolLoopAgent.run("hello ai-sdk");
    expect(receivedShape).toEqual({ prompt: "hello ai-sdk" });
    expect(aiRes.text).toBe("toolloop:hello ai-sdk");

    // 3. LangGraph / LangChain-shaped instance (.invoke({ messages, input }))
    const langGraphAgent = liate.from({
      llm: "sarvam/sarvam-m",
      agent: {
        name: "langgraph-oop",
        framework: {
          type: "langgraph",
          instance: {
            invoke: async (payload: any) => ({
              messages: [
                ...payload.messages,
                { role: "assistant", content: `langgraph:${payload.input}` }
              ]
            })
          }
        }
      }
    });
    const lgRes = await langGraphAgent.run("trace workflow");
    expect(lgRes.text).toBe("langgraph:trace workflow");
    expect(lgRes.model).toBe("sarvam/sarvam-m");
  });

  test("resolves relative TS module paths cleanly from dropped liate.json across directories", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liate-fw-dir-"));
    try {
      fs.writeFileSync(
        path.join(tmpRoot, "external-agent.ts"),
        `export const customMastra = {
          async generate(input: string) {
            return { text: "external-ts:" + input };
          }
        };`,
        "utf-8"
      );
      fs.writeFileSync(
        path.join(tmpRoot, "liate.json"),
        JSON.stringify({
          agent: {
            name: "dropped-mastra",
            framework: {
              type: "mastra",
              module: "./external-agent.ts",
              export: "customMastra"
            }
          }
        }),
        "utf-8"
      );

      // Load from outside tmpRoot -> ./external-agent.ts still resolves relative to liate.json
      const loaded = await liate.load(tmpRoot);
      const res = await loaded.run("hello from liate.json");
      expect(res.text).toBe("external-ts:hello from liate.json");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test("runs real Python external framework script (CrewAI / PydanticAI / AutoGen bridge) via liate.json", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liate-py-fw-"));
    try {
      fs.writeFileSync(
        path.join(tmpRoot, "crew_agent.py"),
        `class MockCrew:
    def kickoff(self, inputs=None):
        val = (inputs or {}).get("input", "")
        return f"crewai:{val}"

crew = MockCrew()
`,
        "utf-8"
      );
      fs.writeFileSync(
        path.join(tmpRoot, "liate.json"),
        JSON.stringify({
          agent: {
            name: "py-crew-wrapper",
            framework: {
              type: "crewai",
              file: "./crew_agent.py",
              export: "crew"
            }
          }
        }),
        "utf-8"
      );

      const loaded = await liate.load(tmpRoot);
      const res = await loaded.run("audit quarterly spend");
      expect(res.text).toBe("crewai:audit quarterly spend");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test("supports FrameworkRegistry custom adapters, structured outputSchema validation, HTTP sandbox rules, and Hono API", async () => {
    FrameworkRegistry.register("acme-fw", async (input, config, ctx) => ({
      text: JSON.stringify({ echo: input, mode: config.options?.mode || "fast", agent: ctx.agentName })
    }));

    try {
      const schema = z.object({ echo: z.string(), mode: z.string(), agent: z.string() });
      const agent = liate.from({
        agent: {
          name: "acme-agent",
          framework: { type: "acme-fw", options: { mode: "turbo" } },
          outputSchema: schema
        }
      });
      const res = await agent.run("verify");
      expect(res.data).toEqual({ echo: "verify", mode: "turbo", agent: "acme-agent" });

      // HTTP adapter interpolates $VAR headers and enforces Layer [E] sandbox rules
      const origFetch = globalThis.fetch;
      let capturedAuth: string | undefined;
      globalThis.fetch = (async (_url: any, init: any) => {
        capturedAuth = init?.headers?.Authorization;
        return new Response(JSON.stringify({ output: "remote-ok" }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }) as any;

      try {
        const httpOut = await FrameworkRunner.execute(
          { type: "http", url: "https://api.example.com/agent", headers: { Authorization: "Bearer $TEST_TOK" } },
          "hi",
          { agentName: "h", intent: "i", state: {}, env: { TEST_TOK: "sec_123" } }
        );
        expect(httpOut.text).toBe("remote-ok");
        expect(capturedAuth).toBe("Bearer sec_123");

        await expect(
          FrameworkRunner.execute(
            { type: "http", url: "https://blocked.example.com/agent" },
            "hi",
            {
              agentName: "h",
              intent: "i",
              state: {},
              env: {},
              sandbox: { denyNetwork: false, allowedDomains: ["api.example.com"], env: {} }
            }
          )
        ).rejects.toThrow("Sandbox Violation");
      } finally {
        globalThis.fetch = origFetch;
      }

      // Hono /run turns inline liate.json spec with framework into live JSON API
      const httpRes = await app.request("/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          input: "api-call",
          spec: {
            agent: {
              name: "hono-fw-agent",
              framework: { type: "acme-fw", options: { mode: "edge" } }
            }
          }
        })
      });
      expect(httpRes.status).toBe(200);
      const body = (await httpRes.json()) as any;
      expect(body.success).toBe(true);
      expect(JSON.parse(body.output)).toEqual({ echo: "api-call", mode: "edge", agent: "hono-fw-agent" });
    } finally {
      FrameworkRegistry.unregister("acme-fw");
    }
  });
});
