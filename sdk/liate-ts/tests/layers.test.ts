import { describe, expect, test } from "bun:test";
import {
  EnvironmentResolver,
  Session,
  Lib,
  Knowledge,
  IntegrationResolver,
  resolveSessionAdapter,
  resolvePgVectorUrl,
  isPgPineconeTarget,
  PgVectorSource,
  PineconeSource,
  resolvePineconeBaseUrl,
  ToolRegistry,
  listBuiltinTools,
  listConnectors,
  ReActLoop,
  AgentVersionControl,
  SubAgentRunner,
  AUM,
  Agent,
  LiateLlmClient,
  DeepgramClient,
  HubResolver,
  listProviders,
  DEEPGRAM_FLUX_WS,
  DEEPGRAM_VOICE_AGENT_WS,
  DEEPGRAM_INDIA_BASE_URL,
  DEEPGRAM_INDIA_VOICE_AGENT_WS,
  resolveDeepgramBaseUrl,
  resolveDeepgramVoiceAgentUrl,
  normalizeModelConfig,
  type AgentTool
} from "@/liate";

describe("Layers: E, I, A, L", () => {
  test("Layer [E] EnvironmentResolver masks secrets and resolves vars", () => {
    expect(EnvironmentResolver.maskSecret("sk_live_abcdef1234")).toBe("sk_l***1234");
    expect(EnvironmentResolver.maskSecret("short")).toBe("******");

    const resolved = EnvironmentResolver.resolve(
      { TOKEN: "$MY_SECRET", MODE: "prod" },
      { MY_SECRET: "secret_xyz" }
    );
    expect(resolved.TOKEN).toBe("secret_xyz");
    expect(resolved.MODE).toBe("prod");
  });

  test("Layer [I] Session manages in-memory messages and state", async () => {
    const session = new Session(":memory:");
    await session.append({ role: "user", content: "hi", timestamp: 1 });
    await session.setState("step", 42);

    expect(session.getMessages().length).toBe(1);
    expect(session.getMessages()[0].content).toBe("hi");
    expect(session.getState("step")).toBe(42);
  });

  test("Layer [I] Lib dynamically imports builtin modules as AgentTools", async () => {
    const loaded = await Lib.import("node:path");
    expect(loaded.exports.length).toBeGreaterThan(0);

    const map = new Map([["path", loaded]]);
    const tools = Lib.asTools(map);
    expect(tools.length).toBeGreaterThan(0);
  });

  test("Layer [A] ReActLoop executes tool calls and emits onStep/onToken", async () => {
    const session = new Session(":memory:");
    const stepsSeen: number[] = [];
    const tokensSeen: string[] = [];

    const addTool: AgentTool = {
      name: "add",
      description: "Add two numbers",
      execute: async (args) => String(Number(args.a) + Number(args.b))
    };

    let turn = 0;
    const mockLlm = {
      chat: async (_messages: any[], opts: any) => {
        turn++;
        if (turn === 1) {
          return {
            text: "",
            model: "mock-model",
            toolCalls: [{ id: "tc_1", name: "add", arguments: { a: 2, b: 3 } }]
          };
        }
        opts?.onToken?.("Result ");
        opts?.onToken?.("is 5");
        return {
          text: "Result is 5",
          model: "mock-model"
        };
      }
    };

    const res = await ReActLoop.execute(
      "Add 2 and 3",
      mockLlm,
      session,
      [addTool],
      { agentName: "MathAgent", intent: "Compute", state: {} },
      {
        maxSteps: 5,
        stream: true,
        onStep: (s) => stepsSeen.push(s.step),
        onToken: (t) => tokensSeen.push(t)
      }
    );

    expect(res.finishReason).toBe("stop");
    expect(res.totalSteps).toBe(2);
    expect(res.text).toBe("Result is 5");
    expect(stepsSeen).toEqual([1, 2]);
    expect(tokensSeen).toEqual(["Result ", "is 5"]);
  });

  test("Layer [L] parseSseStream decodes live SSE token & tool_call chunks", async () => {
    const ssePayload = [
      'data: {"model":"sarvam-105b","choices":[{"delta":{"reasoning_content":"Think..."}}]}\n\n',
      'data: {"model":"sarvam-105b","choices":[{"delta":{"content":"Hello "}}]}\n\n',
      'data: {"model":"sarvam-105b","choices":[{"delta":{"content":"India!"}}]}\n\n',
      'data: {"model":"sarvam-105b","usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15},"choices":[{"delta":{}}]}\n\n',
      "data: [DONE]\n\n"
    ].join("");

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(ssePayload));
        controller.close();
      }
    });

    const fakeResponse = new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" }
    });

    const client = new LiateLlmClient("test-key");
    const tokens: string[] = [];
    const thoughts: string[] = [];

    const parsed = await (client as any).parseSseStream(
      fakeResponse,
      "sarvam-105b",
      (c: string) => tokens.push(c),
      (r: string) => thoughts.push(r)
    );

    expect(tokens).toEqual(["Hello ", "India!"]);
    expect(thoughts).toEqual(["Think..."]);
    expect(parsed.text).toBe("Hello India!");
    expect(parsed.reasoningContent).toBe("Think...");
    expect(parsed.usage?.totalTokens).toBe(15);
  });

  test("Layer [E] assertNetworkAllowed and runWithTimeout enforce sandbox", async () => {
    const blocked = EnvironmentResolver.createSandbox({}, { denyNetwork: true });
    expect(() =>
      EnvironmentResolver.assertNetworkAllowed("https://api.sarvam.ai/v2", blocked)
    ).toThrow("Network access is disabled");

    const allowlisted = EnvironmentResolver.createSandbox({}, {
      allowedDomains: ["sarvam.ai"]
    });
    expect(() =>
      EnvironmentResolver.assertNetworkAllowed("https://api.sarvam.ai/v2", allowlisted)
    ).not.toThrow();
    expect(() =>
      EnvironmentResolver.assertNetworkAllowed("https://evil.example.com", allowlisted)
    ).toThrow("not in allowedDomains");

    await expect(
      EnvironmentResolver.runWithTimeout(
        () => new Promise((r) => setTimeout(() => r("slow"), 100)),
        15,
        "SlowTask"
      )
    ).rejects.toThrow("Sandbox Timeout");
  });

  test("Layer [I] Session delegates load/save to RemoteSessionAdapter", async () => {
    let stored: any = null;
    const adapter = {
      load: async (_id: string) => stored,
      save: async (data: any) => {
        stored = data;
      }
    };

    const s1 = new Session("remote-1", { source: "neon" }, adapter);
    await s1.append({ role: "user", content: "hello remote", timestamp: 100 });
    expect(stored).not.toBeNull();
    expect(stored.messages[0].content).toBe("hello remote");

    const s2 = new Session("remote-1", {}, adapter);
    const loaded = await s2.load();
    expect(loaded.messages.length).toBe(1);
    expect(loaded.messages[0].content).toBe("hello remote");
  });

  test("Layer [A] ReActLoop enforces sandboxTimeoutMs on slow tools", async () => {
    const session = new Session(":memory:");
    const slowTool: AgentTool = {
      name: "slow_tool",
      description: "Sleeps past timeout",
      execute: async () => {
        await new Promise((r) => setTimeout(r, 120));
        return "done";
      }
    };

    let turn = 0;
    const mockLlm = {
      chat: async () => {
        turn++;
        if (turn === 1) {
          return {
            text: "",
            model: "mock-model",
            toolCalls: [{ id: "tc_slow", name: "slow_tool", arguments: {} }]
          };
        }
        return { text: "Recovered after timeout", model: "mock-model" };
      }
    };

    const res = await ReActLoop.execute(
      "Run slow tool",
      mockLlm,
      session,
      [slowTool],
      { agentName: "GuardAgent", intent: "Test timeout", state: {} },
      { maxSteps: 3, sandboxTimeoutMs: 15 }
    );

    expect(res.finishReason).toBe("stop");
    expect(res.steps[0].toolResults?.[0].result).toContain("Sandbox Timeout");
  });

  test("Layer [L] Ollama & OpenRouter 2026 gateways and slug normalization", () => {
    const orNorm = normalizeModelConfig("openrouter/anthropic/claude-sonnet-5.5");
    expect(orNorm.provider).toBe("openrouter");
    expect(orNorm.model).toBe("anthropic/claude-sonnet-5.5");

    const olNorm = normalizeModelConfig("ollama/llama3.2:latest");
    expect(olNorm.provider).toBe("ollama");
    expect(olNorm.model).toBe("llama3.2:latest");

    const orHub = HubResolver.loadLLM("openrouter");
    expect(orHub.endpoint).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(orHub.models_endpoint).toBe("https://openrouter.ai/api/v1/models");
    expect(orHub.headers["X-OpenRouter-Title"]).toBe("Liate");

    const olHub = HubResolver.loadLLM("ollama");
    expect(olHub.endpoint).toBe("http://localhost:11434/v1/chat/completions");
    expect(olHub.models_endpoint).toBe("http://localhost:11434/v1/models");
  });

  test("Layer [I] modular adapters, knowledge, and API/webhook connectors resolve cleanly", async () => {
    expect(resolveSessionAdapter(":memory:").id).toBe("in-memory");
    expect(resolveSessionAdapter("sessions/demo").id).toBe("file-json");

    const connectorIds = listConnectors().map((c) => c.id);
    expect(connectorIds).toContain("http-api");
    expect(connectorIds).toContain("webhook");

    const ctx = await Knowledge.resolve("OpenLiate uses 5 layers L I A T E.");
    expect(ctx.documents.length).toBe(1);

    const tools = await IntegrationResolver.resolveIntegrationTools({
      knowledge: "OpenLiate L I A T E spec",
      apis: {
        weather: { baseUrl: "https://api.example.com", description: "Weather API" }
      },
      webhooks: {
        alerts: { url: "https://hooks.example.com/123", description: "Alerts webhook" }
      }
    });

    const toolNames = tools.map((t) => t.name);
    expect(toolNames).toContain("search_knowledge");
    expect(toolNames).toContain("api_weather");
    expect(toolNames).toContain("webhook_alerts");
  });

  test("Layer [A] AgentVersionControl snapshots, hashes, diffs, and rolls back without E secrets", () => {
    const vc = new AgentVersionControl(":memory:");

    const v1 = vc.commit(
      {
        L: "sarvam/sarvam-105b",
        I: { memory: ":memory:" },
        A: { name: "SupportBot", intent: "Help customers politely", maxSteps: 5 },
        T: ["time"]
      },
      { version: "0.1.0", message: "Initial Sarvam release" }
    );

    const v2 = vc.commit(
      {
        L: { default: "sarvam/sarvam-105b", fast: "groq/qwen/qwen3.8-27b" },
        I: { memory: ":memory:" },
        A: { name: "SupportBot", intent: "Help customers concisely", maxSteps: 8 },
        T: ["time", "search"]
      },
      { version: "0.2.0", message: "Upgrade to Multi-Model L" }
    );

    expect(v1.hash).toHaveLength(12);
    expect(v2.parentHash).toBe(v1.hash);
    expect((v1.spec as any).E).toBeUndefined();

    const history = vc.log("SupportBot");
    expect(history.map((h) => h.version)).toEqual(["0.1.0", "0.2.0"]);

    const diff = vc.diff("SupportBot", "0.1.0", "0.2.0");
    expect(diff.changed).toBe(true);
    expect(diff.changes.some((c) => c.layer === "L")).toBe(true);
    expect(diff.changes.some((c) => c.layer === "A" && c.field === "intent")).toBe(true);
    expect(diff.changes.some((c) => c.layer === "T")).toBe(true);

    const rolledBack = vc.checkout("SupportBot", "0.1.0");
    expect(rolledBack.spec.L).toBe("sarvam/sarvam-105b");
    expect(rolledBack.spec.A.maxSteps).toBe(5);
  });

  test("Layer [A] subAgents resolve modelTag from L cleanly without L inside A", async () => {
    const mod = AUM.parse({
      L: { default: "sarvam/sarvam-105b", fast: "groq/qwen/qwen3.8-27b" },
      A: {
        name: "Coordinator",
        intent: "Coordinate work",
        subAgents: [
          { name: "researcher", intent: "Find facts", modelTag: "fast", maxSteps: 3 },
          { name: "writer", intent: "Write prose" }
        ]
      }
    });

    expect((mod.A as any).subAgents).toHaveLength(2);
    expect((mod.A as any).subAgents[0].L).toBeUndefined();

    const agent = new Agent({
      name: "Coordinator",
      layerL: mod.L,
      subAgents: (mod.A as any).subAgents
    });
    expect(agent.getSubAgents()).toEqual(["researcher", "writer"]);

    const usedModels: string[] = [];
    const origExecute = ReActLoop.execute;
    (ReActLoop as any).execute = async (_p: any, _llm: any, _mem: any, tools: any, ctx: any, opts: any) => {
      usedModels.push(`${ctx.agentName}:${opts.model}`);
      return { text: `sub-result:${ctx.agentName}`, steps: [], totalSteps: 1, model: opts.model, durationMs: 0, finishReason: "stop" };
    };

    try {
      const rDirect = await agent.run("Research Liate", { subAgent: "researcher" });
      expect(rDirect.text).toBe("sub-result:researcher");
      expect(usedModels[0]).toBe("researcher:groq/qwen/qwen3.8-27b");

      const rWriter = await agent.run("Write summary", { subAgent: "writer" });
      expect(rWriter.text).toBe("sub-result:writer");
      expect(usedModels[1]).toBe("writer:sarvam/sarvam-105b");

      const tools = SubAgentRunner.buildTools((mod.A as any).subAgents, {
        parentName: "Coordinator",
        parentIntent: "Coordinate",
        parentVersion: "0.0.1",
        defaultMaxSteps: 5,
        tools: [],
        resolveModel: (tag?: string) => (tag === "fast" ? "groq/qwen/qwen3.8-27b" : "sarvam/sarvam-105b")
      });
      expect(tools.map((t) => t.name)).toEqual(["subagent_researcher", "subagent_writer"]);
    } finally {
      (ReActLoop as any).execute = origExecute;
    }
  });

  test("Layer [I].context flows through AUM, IntegrationResolver, and AgentContext into ReActLoop", async () => {
    const mod = AUM.parse({
      L: "groq/qwen/qwen3.8-27b",
      I: {
        memory: ":memory:",
        context: { org: "OpenLiate", region: "India" }
      },
      A: { name: "ContextAgent", intent: "Answer using org context." }
    });

    expect(mod.I?.context).toEqual({ org: "OpenLiate", region: "India" });
    const block = IntegrationResolver.formatContextBlock(mod.I?.context as any);
    expect(block).toContain("<context>");
    expect(block).toContain('"org": "OpenLiate"');

    let capturedCtx: any = null;
    const origExecute = ReActLoop.execute;
    (ReActLoop as any).execute = async (_p: any, _llm: any, _mem: any, _tools: any, ctx: any, opts: any) => {
      capturedCtx = ctx;
      return { text: "ok", steps: [], totalSteps: 1, model: opts.model, durationMs: 0, finishReason: "stop" };
    };

    try {
      const agent = new Agent({
        name: "ContextAgent",
        model: "groq/qwen/qwen3.8-27b",
        intent: "Answer using org context.",
        context: mod.I?.context as any
      });
      await agent.run("Hello", { context: { tier: "enterprise" } });
      expect(capturedCtx.intent).toContain("<context>");
      expect(capturedCtx.state.context).toEqual({
        org: "OpenLiate",
        region: "India",
        tier: "enterprise"
      });
    } finally {
      (ReActLoop as any).execute = origExecute;
    }
  });

  test("Layer [I] SQLite & Postgres adapters match URIs and persist real bun:sqlite sessions", async () => {
    expect(resolveSessionAdapter("sqlite://.liate/test.db").id).toBe("sqlite");
    expect(resolveSessionAdapter("libsql://demo.turso.io#u1").id).toBe("sqlite");
    expect(resolveSessionAdapter("postgresql://localhost:5432/liate#s1").id).toBe("postgres");
    expect(resolveSessionAdapter("neon://session_abc").id).toBe("postgres");
    expect(resolveSessionAdapter("supabase://session_xyz").id).toBe("postgres");

    const fs = await import("node:fs");
    const dbFile = "temp/test-memory-suite.db";
    if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);

    const s1 = new Session(`sqlite://${dbFile}#user_42`);
    await s1.append({ role: "user", content: "hello sqlite", timestamp: 1 });
    await s1.setState("plan", "pro");

    const s2 = new Session(`sqlite://${dbFile}#user_42`);
    const loaded = await s2.load();
    expect(loaded.sessionId).toBe("user_42");
    expect(loaded.messages.length).toBe(1);
    expect(loaded.messages[0].content).toBe("hello sqlite");
    expect(loaded.state.plan).toBe("pro");

    await s1.close();
    await s2.close();
    if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  });

  test("Layer [I] 2026 pgvector URL resolution and Pinecone REST 2026-07 upsert/query work cleanly", async () => {
    process.env.NEON_DATABASE_URL = "postgresql://neon-host/neondb";
    process.env.SUPABASE_DB_URL = "postgresql://supabase-host/postgres";
    expect(resolvePgVectorUrl("neon")).toBe("postgresql://neon-host/neondb");
    expect(resolvePgVectorUrl("supabase")).toBe("postgresql://supabase-host/postgres");
    expect(resolvePgVectorUrl("postgresql://127.0.0.1:5432/liate")).toBe("postgresql://127.0.0.1:5432/liate");

    const tool = await IntegrationResolver.resolveKnowledgeTool({
      knowledge: { vector: "neon", embedModel: "sarvam/embeddinggemma-2", topK: 3 }
    });
    expect(tool?.name).toBe("search_knowledge");

    const seenHeaders: any[] = [];
    const srv = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        seenHeaders.push({
          path: url.pathname,
          apiKey: req.headers.get("api-key"),
          apiVersion: req.headers.get("x-pinecone-api-version")
        });
        if (url.pathname === "/vectors/upsert") {
          return Response.json({ upsertedCount: 1 });
        }
        return Response.json({
          matches: [
            { id: "doc1", score: 0.96, metadata: { source: "docs/rag.md", content: "LIATE 2026 RAG" } }
          ]
        });
      }
    });

    try {
      const pc = new PineconeSource({
        vector: "pinecone",
        embedModel: "sarvam/embeddinggemma-2",
        indexHost: `127.0.0.1:${srv.port}`,
        apiKey: "pcsk_test_2026",
        namespace: "prod"
      });
      const count = await pc.upsert(
        [{ id: "doc1", source: "docs/rag.md", content: "LIATE 2026 RAG" }],
        [[0.1, 0.2, 0.3]]
      );
      expect(count).toBe(1);

      const hits = await pc.query("LIATE RAG", [0.1, 0.2, 0.3]);
      expect(hits).toHaveLength(1);
      expect(hits[0].score).toBe(0.96);
      expect(seenHeaders[0].apiVersion).toBe("2026-07");
      expect(seenHeaders[0].apiKey).toBe("pcsk_test_2026");

      // Pinecone Local keyless HTTP mode via Knowledge.ingest
      const localCount = await Knowledge.ingest(
        [{ id: "doc2", source: "docs/local.md", content: "Pinecone Local OSS dev" }],
        {
          vector: "pinecone-local",
          embedModel: "sarvam/embeddinggemma-2",
          indexHost: `http://127.0.0.1:${srv.port}`
        },
        [[0.4, 0.5, 0.6]]
      );
      expect(localCount).toBe(1);
      expect(seenHeaders[seenHeaders.length - 1].apiKey).toBe("pclocal");
    } finally {
      srv.stop();
    }

    expect(
      resolvePineconeBaseUrl({ vector: "pinecone", indexHost: "my-idx-123.svc.pinecone.io" })
    ).toEqual({ baseUrl: "https://my-idx-123.svc.pinecone.io", isLocal: false });
    expect(resolvePineconeBaseUrl({ vector: "pinecone-local" })).toEqual({
      baseUrl: "http://127.0.0.1:5081",
      isLocal: true
    });
    expect(isPgPineconeTarget("pg_pinecone")).toBe(true);
    expect(isPgPineconeTarget("pgvector")).toBe(false);
    expect(
      resolvePgVectorUrl("pg_pinecone", "postgresql://127.0.0.1:5432/liate")
    ).toBe("postgresql://127.0.0.1:5432/liate");

    // Verify cloud target requires API key while pg_pinecone emits USING pinecone SQL
    const cloudNoKey = new PineconeSource({
      vector: "pinecone",
      embedModel: "sarvam/embeddinggemma-2",
      indexHost: "https://cloud-idx.svc.pinecone.io"
    });
    expect(cloudNoKey.query("test", [0.1, 0.2])).rejects.toThrow("PINECONE_API_KEY");

    const origBunSql = (globalThis as any).Bun?.SQL;
    const executedSql: string[] = [];
    (globalThis as any).Bun.SQL = class MockSql {
      async unsafe(sqlText: string) {
        executedSql.push(sqlText);
        return [];
      }
      async close() {}
    };
    try {
      const pgPinecone = new PgVectorSource({
        vector: "pg_pinecone",
        databaseUrl: "postgresql://127.0.0.1:5432/liate",
        embedModel: "sarvam/embeddinggemma-2",
        pineconeMode: "local",
        table: "pinecone_docs"
      });
      await pgPinecone.upsert(
        [{ id: "p1", source: "pg", content: "Open-source pg_pinecone" }],
        [[0.2, 0.4, 0.6]]
      );
      expect(executedSql.some((s) => s.includes("CREATE EXTENSION IF NOT EXISTS pg_pinecone"))).toBe(true);
      expect(
        executedSql.some((s) => s.includes("USING pinecone (embedding vector_cosine_ops) WITH (mode = 'local')"))
      ).toBe(true);
    } finally {
      (globalThis as any).Bun.SQL = origBunSql;
    }

    // Full end-to-end test: real /embeddings + real in-memory Pinecone Local cosine server via Knowledge.resolve -> ingest -> search_knowledge tool
    const storedVectors: Array<{ id: string; values: number[]; metadata: Record<string, any> }> = [];
    const embedFor = (text: string): number[] => {
      const t = text.toLowerCase();
      if (t.includes("pinecone")) return [0.95, 0.05, 0.0];
      if (t.includes("pg_pinecone")) return [0.85, 0.15, 0.0];
      return [0.1, 0.9, 0.0];
    };
    const dot = (a: number[], b: number[]) => a.reduce((acc, v, idx) => acc + v * (b[idx] ?? 0), 0);

    const embedSrv = Bun.serve({
      port: 0,
      async fetch(req) {
        const body: any = await req.json();
        const inputs: string[] = Array.isArray(body.input) ? body.input : [String(body.input || "")];
        return Response.json({
          data: inputs.map((item, index) => ({ index, embedding: embedFor(item) }))
        });
      }
    });

    const pineconeLocalSrv = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const body: any = await req.json();
        if (url.pathname === "/vectors/upsert") {
          for (const v of body.vectors || []) {
            storedVectors.push(v);
          }
          return Response.json({ upsertedCount: (body.vectors || []).length });
        }
        const qVec: number[] = body.vector || [];
        const ranked = storedVectors
          .map((item) => ({
            id: item.id,
            score: dot(item.values, qVec),
            metadata: item.metadata
          }))
          .sort((a, b) => b.score - a.score)
          .slice(0, body.topK ?? 5);
        return Response.json({ matches: ranked });
      }
    });

    try {
      const kConfig = {
        files: [],
        vector: "pinecone-local",
        indexHost: `http://127.0.0.1:${pineconeLocalSrv.port}`,
        embedModel: "ollama/nomic-embed-text",
        embedBaseUrl: `http://127.0.0.1:${embedSrv.port}`,
        topK: 2
      };

      const ctx = await Knowledge.resolve(kConfig);
      expect(ctx.vectorConfig?.vector).toBe("pinecone-local");

      const ingested = await Knowledge.ingest(
        [
          { id: "v1", source: "rag/sarvam.md", content: "Sarvam 105B voice and Hindi workflows." },
          { id: "v2", source: "rag/pinecone.md", content: "Pinecone Local runs keyless vector search on localhost." }
        ],
        ctx.vectorConfig!
      );
      expect(ingested).toBe(2);

      const searchTool = await IntegrationResolver.resolveKnowledgeTool({
        knowledge: kConfig
      });
      expect(searchTool).toBeDefined();

      const toolOutput = await searchTool!.execute({ query: "How does pinecone run locally?" }, {
        agentName: "e2e-rag",
        intent: "test",
        state: {}
      });
      expect(toolOutput).toContain("rag/pinecone.md");
      expect(toolOutput).toContain("Pinecone Local runs keyless vector search on localhost.");
    } finally {
      embedSrv.stop();
      pineconeLocalSrv.stop();
    }
  });

  test("Layer [T] resolves builtin tools, API tools, and inline MCP v2 tools together", async () => {
    expect(listBuiltinTools()).toContain("datetime");
    expect(listBuiltinTools()).toContain("math");

    const srv = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        return Response.json({ path: url.pathname, auth: req.headers.get("authorization") });
      }
    });

    try {
      const tools = await ToolRegistry.resolveTools(
        [
          "builtin:datetime",
          "builtin:math",
          {
            type: "api",
            name: "user_lookup",
            description: "Lookup user by ID",
            method: "GET",
            url: `http://127.0.0.1:${srv.port}/users/{userId}`,
            headers: { Authorization: "Bearer $DEMO_KEY" }
          },
          {
            type: "mcp-inline",
            name: "local-mcp",
            tools: [
              {
                name: "greet",
                description: "Greet someone",
                parameters: {
                  type: "object",
                  properties: { name: { type: "string" } },
                  required: ["name"]
                },
                execute: async (a: any) => `Namaste, ${a.name}!`
              }
            ]
          }
        ],
        { DEMO_KEY: "tok_abc" }
      );

      expect(tools.map((t) => t.name)).toEqual(["datetime", "math", "user_lookup", "greet"]);

      const mathOut = JSON.parse(String(await tools[1].execute({ expression: "(10 + 5) * 2" })));
      expect(mathOut.result).toBe(30);

      const apiOut = JSON.parse(String(await tools[2].execute({ userId: "u_99" })));
      expect(apiOut.path).toBe("/users/u_99");
      expect(apiOut.auth).toBe("Bearer tok_abc");

      const mcpOut = await tools[3].execute({ name: "Vinod" });
      expect(mcpOut).toBe("Namaste, Vinod!");
    } finally {
      srv.stop();
    }
  });

  test("Deepgram [L]: provider registration, prefix routing, STT/TTS query contracts, chat delegation & {stt,tts} model discovery", async () => {
    expect(listProviders().map((p) => p.id)).toContain("deepgram");
    expect(DEEPGRAM_FLUX_WS).toBe("wss://api.deepgram.com/v2/listen");
    expect(DEEPGRAM_VOICE_AGENT_WS).toBe("wss://agent.deepgram.com/v1/agent/converse");

    expect(normalizeModelConfig("nova-3")).toEqual({ provider: "deepgram", model: "nova-3" });
    expect(normalizeModelConfig("flux-general-en")).toEqual({ provider: "deepgram", model: "flux-general-en" });
    expect(normalizeModelConfig("aura-2-thalia-en")).toEqual({ provider: "deepgram", model: "aura-2-thalia-en" });
    expect(normalizeModelConfig("deepgram/nova-3-medical")).toEqual({ provider: "deepgram", model: "nova-3-medical" });

    let capturedSpeak: { path: string; auth: string | null; query: Record<string, string>; body: any } | null = null;
    let capturedListenJson: { path: string; auth: string | null; query: Record<string, string>; body: any } | null = null;
    let capturedListenBin: { auth: string | null; contentType: string | null; query: Record<string, string>; byteLength: number } | null = null;
    let capturedModelsAuth: string | null = null;

    const srv = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const query = Object.fromEntries(url.searchParams.entries());
        const auth = req.headers.get("authorization");

        if (url.pathname === "/speak") {
          const body = await req.json();
          capturedSpeak = { path: url.pathname, auth, query, body };
          return new Response(new Uint8Array([1, 2, 3, 4]), {
            headers: { "Content-Type": "audio/mpeg" }
          });
        }

        if (url.pathname === "/listen") {
          const contentType = req.headers.get("content-type");
          if (contentType?.includes("application/json")) {
            const body = await req.json();
            capturedListenJson = { path: url.pathname, auth, query, body };
          } else {
            const bytes = new Uint8Array(await req.arrayBuffer());
            capturedListenBin = { auth, contentType, query, byteLength: bytes.byteLength };
          }
          return Response.json({
            metadata: { request_id: "req_dg_1", duration: 1.5 },
            results: {
              channels: [
                {
                  detected_language: "en",
                  alternatives: [
                    {
                      transcript: "Hello from Deepgram Nova 3",
                      confidence: 0.99,
                      words: [{ word: "hello", start: 0.1, end: 0.3 }]
                    }
                  ]
                }
              ]
            }
          });
        }

        if (url.pathname === "/models") {
          capturedModelsAuth = auth;
          return Response.json({
            stt: [
              { name: "Nova 3", canonical_name: "nova-3", architecture: "nova-3" },
              { name: "Flux General", canonical_name: "flux-general-en", architecture: "flux" }
            ],
            tts: [
              { name: "Aura 2 Thalia", canonical_name: "aura-2-thalia-en", architecture: "aura-2" }
            ]
          });
        }

        return new Response("Not Found", { status: 404 });
      }
    });

    const prevBase = process.env.DEEPGRAM_BASE_URL;
    const prevRegion = process.env.DEEPGRAM_REGION;
    process.env.DEEPGRAM_BASE_URL = `http://127.0.0.1:${srv.port}`;
    delete process.env.DEEPGRAM_REGION;

    try {
      const hub = HubResolver.loadLLM("deepgram");
      expect(hub.stt_endpoint).toBe(`http://127.0.0.1:${srv.port}/listen`);
      expect(hub.tts_endpoint).toBe(`http://127.0.0.1:${srv.port}/speak`);
      expect(hub.voice_agent_endpoint).toBe(DEEPGRAM_VOICE_AGENT_WS);

      const client = new DeepgramClient("dg_test_key");

      const tts = await client.tts({
        text: "Namaste from Aura 2",
        model: "deepgram/aura-2-thalia-en",
        encoding: "mp3",
        sampleRate: 24000
      });
      expect(capturedSpeak?.auth).toBe("Token dg_test_key");
      expect(capturedSpeak?.query).toEqual({
        model: "aura-2-thalia-en",
        encoding: "mp3",
        sample_rate: "24000"
      });
      expect(capturedSpeak?.body).toEqual({ text: "Namaste from Aura 2" });
      expect(tts.byteLength).toBe(4);
      expect(tts.contentType).toBe("audio/mpeg");

      const chatTts = await client.chat([{ role: "user", content: "Speak this" }], {
        model: "deepgram/aura-2-thalia-en"
      });
      expect(chatTts.model).toBe("aura-2-thalia-en");
      expect(chatTts.audioBase64).toBe(Buffer.from([1, 2, 3, 4]).toString("base64"));

      await expect(
        client.chat([{ role: "user", content: "Hi" }], { model: "deepgram/nova-3" })
      ).rejects.toThrow("Speech-to-Text");

      const sttUrlRes = await client.stt({
        url: "https://example.com/sample.wav",
        model: "deepgram/nova-3",
        smartFormat: true,
        language: "en",
        diarize: true
      });
      expect(capturedListenJson?.auth).toBe("Token dg_test_key");
      expect(capturedListenJson?.query).toEqual({
        model: "nova-3",
        language: "en",
        smart_format: "true",
        diarize: "true"
      });
      expect(capturedListenJson?.body).toEqual({ url: "https://example.com/sample.wav" });
      expect(sttUrlRes.transcript).toBe("Hello from Deepgram Nova 3");
      expect(sttUrlRes.confidence).toBe(0.99);
      expect(sttUrlRes.detectedLanguage).toBe("en");

      const sttBinRes = await client.stt({
        audio: Buffer.from([10, 20, 30]),
        contentType: "audio/wav",
        model: "nova-3"
      });
      expect(capturedListenBin?.auth).toBe("Token dg_test_key");
      expect(capturedListenBin?.contentType).toBe("audio/wav");
      expect(capturedListenBin?.byteLength).toBe(3);
      expect(sttBinRes.transcript).toBe("Hello from Deepgram Nova 3");

      const discovered = await LiateLlmClient.fetchModels("deepgram", "dg_test_key");
      expect(capturedModelsAuth).toBe("Token dg_test_key");
      expect(discovered.map((m) => m.id)).toEqual([
        "deepgram/nova-3",
        "deepgram/flux-general-en",
        "deepgram/aura-2-thalia-en"
      ]);

      // India residency endpoints (api.in.deepgram.com) & mip_opt_out=true
      expect(DEEPGRAM_INDIA_BASE_URL).toBe("https://api.in.deepgram.com/v1");
      expect(DEEPGRAM_INDIA_VOICE_AGENT_WS).toBe("wss://api.in.deepgram.com/v1/agent/converse");
      expect(resolveDeepgramBaseUrl("in")).toBe("https://api.in.deepgram.com/v1");
      expect(resolveDeepgramVoiceAgentUrl("india")).toBe("wss://api.in.deepgram.com/v1/agent/converse");

      const hubIn = HubResolver.loadLLM("deepgram-in");
      expect(hubIn.base_url).toBe("https://api.in.deepgram.com/v1");
      expect(hubIn.stt_endpoint).toBe("https://api.in.deepgram.com/v1/listen");
      expect(hubIn.tts_endpoint).toBe("https://api.in.deepgram.com/v1/speak");
      expect(hubIn.voice_agent_endpoint).toBe("wss://api.in.deepgram.com/v1/agent/converse");

      delete process.env.DEEPGRAM_BASE_URL;
      process.env.DEEPGRAM_REGION = "in";
      const hubRegionIn = HubResolver.loadLLM("deepgram");
      expect(hubRegionIn.base_url).toBe("https://api.in.deepgram.com/v1");
      expect(hubRegionIn.voice_agent_endpoint).toBe("wss://api.in.deepgram.com/v1/agent/converse");
      delete process.env.DEEPGRAM_REGION;

      const mipStt = await client.stt({
        url: "https://example.com/in.wav",
        model: "deepgram-in/nova-3",
        baseUrl: `http://127.0.0.1:${srv.port}`,
        mipOptOut: true
      });
      expect(mipStt.transcript).toBe("Hello from Deepgram Nova 3");
      expect(capturedListenJson?.query.mip_opt_out).toBe("true");

      // Voice Agent WebSocket handshake & streaming test
      let wsProtocol: string | null = null;
      let wsSettings: any = null;
      let wsInjectedMsg: any = null;
      const wsSrv = Bun.serve({
        port: 0,
        fetch(req, server) {
          wsProtocol = req.headers.get("sec-websocket-protocol");
          if (server.upgrade(req)) return;
          return new Response("Upgrade failed", { status: 400 });
        },
        websocket: {
          open(ws) {
            ws.send(JSON.stringify({ type: "Welcome", request_id: "req_va_1" }));
          },
          message(ws, data) {
            const msg = JSON.parse(String(data));
            if (msg.type === "Settings") {
              wsSettings = msg;
              ws.send(JSON.stringify({ type: "SettingsApplied" }));
            } else if (msg.type === "InjectUserMessage") {
              wsInjectedMsg = msg;
              ws.send(JSON.stringify({ type: "ConversationText", role: "assistant", content: "Namaste!" }));
              ws.send(new Uint8Array([9, 8, 7, 6]));
              ws.send(JSON.stringify({ type: "AgentAudioDone" }));
            }
          }
        }
      });

      try {
        const events: string[] = [];
        const audioChunks: number[] = [];
        let doneResolve!: () => void;
        const donePromise = new Promise<void>((res) => { doneResolve = res; });

        process.env.DEEPGRAM_BASE_URL = `http://127.0.0.1:${srv.port}`;

        const vaSession = await client.voiceAgent({
          endpoint: `ws://127.0.0.1:${wsSrv.port}/v1/agent/converse`,
          thinkProvider: "open_ai",
          thinkModel: "gpt-4o-mini",
          prompt: "Respond briefly.",
          onEvent: (ev) => {
            events.push(ev.type);
            if (ev.type === "AgentAudioDone") doneResolve();
          },
          onAudio: (chunk) => audioChunks.push(chunk.byteLength)
        });

        expect(vaSession.requestId).toBe("req_va_1");
        expect(wsProtocol).toContain("token");
        expect(wsProtocol).toContain("dg_test_key");
        expect(wsSettings?.agent?.listen?.provider?.model).toBe("nova-3");
        expect(wsSettings?.agent?.speak?.provider?.model).toBe("aura-2-thalia-en");

        vaSession.sendMessage("Hi there");
        await donePromise;
        expect(wsInjectedMsg).toEqual({ type: "InjectUserMessage", content: "Hi there" });
        expect(events).toContain("SettingsApplied");
        expect(events).toContain("ConversationText");
        expect(events).toContain("AgentAudioDone");
        expect(audioChunks).toEqual([4]);
        vaSession.close();
      } finally {
        wsSrv.stop();
      }
    } finally {
      if (prevBase === undefined) {
        delete process.env.DEEPGRAM_BASE_URL;
      } else {
        process.env.DEEPGRAM_BASE_URL = prevBase;
      }
      if (prevRegion === undefined) {
        delete process.env.DEEPGRAM_REGION;
      } else {
        process.env.DEEPGRAM_REGION = prevRegion;
      }
      srv.stop();
    }
  });
});
