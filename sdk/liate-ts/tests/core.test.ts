import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AUM,
  liate,
  Agent,
  LiateLlmClient,
  scaffoldProject,
  AgentVersionControl,
  VERSION,
  parseSemver,
  isValidSemver,
  compareSemver,
  satisfiesMinVersion,
  satisfiesVersionRange,
  assertMinVersion,
  getVersionInfo,
  getUserAgent,
  formatVersionBanner,
  buildAgentCard,
  generateAumJsonSchema,
  generateOpenApiSpec,
  AUM_SCHEMA_ID
} from "@/liate";
import { listLocalHubAgents } from "@/cli/resolver";

describe("Core: AUM & OM (class extends liate)", () => {
  test("AUM.parse normalizes shorthand L·I·A·T·E", () => {
    const mod = AUM.parse({
      L: "sarvam/sarvam-105b-conversations",
      I: { memory: "ephemeral" },
      A: { name: "StarterAgent", intent: "Help builders" },
      T: ["time"],
      E: { API_KEY: "$SARVAM_API_KEY" }
    });

    expect(mod.L).toBe("sarvam/sarvam-105b-conversations");
    expect((mod.A as any).name).toBe("StarterAgent");
    expect((mod.A as any).maxSteps).toBe(10);
    expect(mod.I?.memory).toBe("ephemeral");
  });

  test("AUM.parse normalizes Full Name and lowercase styles", () => {
    const full = AUM.parse({
      LLM: "neon/gpt-4o",
      Integration: { memory: "mem" },
      Agent: "FullNameAgent",
      Tools: [],
      Environment: {}
    });
    expect((full.A as any).name).toBe("FullNameAgent");
    expect(full.L).toBe("neon/gpt-4o");

    const lower = AUM.parse({
      llm: "sarvam/sarvam-m",
      integration: { state: { tier: "pro" } },
      agent: { name: "LowerAgent", maxSteps: 5 },
      tools: [],
      environment: {}
    });
    expect((lower.A as any).name).toBe("LowerAgent");
    expect((lower.A as any).maxSteps).toBe(5);
    expect(lower.I?.state?.tier).toBe("pro");
  });

  test("AUM.parse parses TypeScript OOP class string", () => {
    const source = `
      import { liate } from "@openliate/liate";
      export class DemoAgent extends liate {
        L = "sarvam/sarvam-105b-conversations";
        A = { name: "DemoClassAgent", intent: "OOP test" };
      }
    `;
    const mod = AUM.parse(source);
    expect(mod.L).toBe("sarvam/sarvam-105b-conversations");
    expect((mod.A as any).name).toBe("DemoClassAgent");
  });

  test("AUM.resolveEnvironment expands $VAR references", () => {
    const mod = AUM.parse({
      L: "sarvam/sarvam-105b-conversations",
      A: { name: "EnvAgent" },
      E: { SARVAM_API_KEY: "$TEST_KEY", STATIC: "ok" }
    });
    const resolved = AUM.resolveEnvironment(mod, { TEST_KEY: "sk_test_12345" });
    expect(resolved.E?.SARVAM_API_KEY).toBe("sk_test_12345");
    expect(resolved.E?.STATIC).toBe("ok");
  });

  test("OOP subclassing (class extends liate) exports valid AUM module", () => {
    class CustomAgent extends liate {
      L = "sarvam/sarvam-105b-conversations";
      I = { memory: "ephemeral" };
      A = { name: "CustomOOP", intent: "Verify OOP inheritance" };
    }
    const inst = new CustomAgent();
    const mod = inst.toModule();
    expect((mod.A as any).name).toBe("CustomOOP");
    expect(mod.L).toBe("sarvam/sarvam-105b-conversations");
  });

  test("Layer [I] accepts optional agentId and email identity metadata", () => {
    const mod = AUM.parse({
      L: "sarvam/sarvam-105b-conversations",
      I: {
        memory: ":memory:",
        agentId: "agent_01abc",
        email: "research@liate.dev"
      },
      A: { name: "IdentityAgent" }
    });
    expect(mod.I?.agentId).toBe("agent_01abc");
    expect(mod.I?.email).toBe("research@liate.dev");
  });

  test("Strict Layer [L]: never hardcodes silent model defaults", async () => {
    expect(() => new Agent({ name: "NoModelAgent" })).toThrow("never hardcodes silent model defaults");

    const client = new LiateLlmClient();
    await expect(client.chat([{ role: "user", content: "hi" }])).rejects.toThrow(
      "Missing required Layer [L] model definition"
    );
    await expect(client.tts({ text: "hi" })).rejects.toThrow(
      "Missing required Layer [L] model definition"
    );
    await expect(client.stt({ url: "https://example.com/a.wav" })).rejects.toThrow(
      "Missing required Layer [L] model definition"
    );
    await expect(client.decide({ x: 1 }, { q: {} })).rejects.toThrow(
      "Missing required Layer [L] model definition"
    );
    await expect(client.voiceAgent({ apiKey: "k" })).rejects.toThrow(
      "Missing required Voice Agent think configuration"
    );
    expect(() => scaffoldProject({ name: "no-model-agent" })).toThrow(
      "Missing required Layer [L] model for scaffoldProject"
    );

    class MissingL extends liate {
      agent = { name: "MissingL" };
    }
    const inst = new MissingL();
    expect(() => inst.toModule()).toThrow("Invalid AUM Module");
  });

  test("Lowercase layer properties work across TS class, AgentVersionControl, and CLI hub resolver", () => {
    class LowercaseAgent extends liate {
      llm = "sarvam/sarvam-105b";
      integration = { memory: ":memory:" };
      agent = { name: "lower-agent", version: "0.5.0", intent: "Lowercase syntax", maxSteps: 4 };
      tools = [];
      environment = { SARVAM_API_KEY: "$SARVAM_API_KEY" };
    }

    const inst = new LowercaseAgent();
    const mod = inst.toModule();
    expect(mod.L).toBe("sarvam/sarvam-105b");
    expect((mod.A as any).name).toBe("lower-agent");
    expect((mod.A as any).maxSteps).toBe(4);
    expect(mod.E?.SARVAM_API_KEY).toBe("$SARVAM_API_KEY");

    const vc = new AgentVersionControl(":memory:");
    const snap = vc.commit({
      llm: "sarvam/sarvam-105b",
      integration: { memory: ":memory:" },
      agent: { name: "lower-vc", version: "0.5.0" },
      tools: []
    });
    expect(snap.agentName).toBe("lower-vc");
    expect(snap.spec.L).toBe("sarvam/sarvam-105b");

    const hubAgents = listLocalHubAgents();
    expect(hubAgents.length).toBeGreaterThanOrEqual(21);
    const sarvamHub = hubAgents.find((h) => h.id === "sarvam-agent");
    expect(sarvamHub?.model).toBe("sarvam/sarvam-105b");
    expect(sarvamHub?.name).toBe("sarvam-agent");
  });

  test("scaffoldProject resolves provider env keys dynamically with zero hardcoded model", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liate-scaffold-"));
    try {
      const tsRes = scaffoldProject({
        name: "dg-voice",
        model: "deepgram-in/aura-2-thalia-en",
        availableModels: ["deepgram-in/aura-2-thalia-en", "deepgram-in/nova-3"],
        targetDir: path.join(tmpRoot, "dg-ts"),
        lang: "ts"
      });
      expect(tsRes.provider).toBe("deepgram-in");
      expect(tsRes.model).toBe("deepgram-in/aura-2-thalia-en");
      const agentTs = fs.readFileSync(path.join(tsRes.projectDir, "agent.ts"), "utf-8");
      expect(agentTs).toContain("// Registered providers:");
      expect(agentTs).toContain("Live models discovered from deepgram-in: deepgram-in/aura-2-thalia-en, deepgram-in/nova-3");
      expect(agentTs).toContain('llm = "deepgram-in/aura-2-thalia-en"');
      const agentJson = JSON.parse(fs.readFileSync(path.join(tsRes.projectDir, "agent.json"), "utf-8"));
      expect(agentJson.llm).toBe("deepgram-in/aura-2-thalia-en");
      expect(agentJson.environment).toEqual({
        DEEPGRAM_API_KEY: "$DEEPGRAM_API_KEY",
        DEEPGRAM_REGION: "$DEEPGRAM_REGION"
      });
      const envExample = fs.readFileSync(path.join(tsRes.projectDir, ".env.example"), "utf-8");
      expect(envExample).toContain("DEEPGRAM_API_KEY=");
      expect(envExample).toContain("DEEPGRAM_REGION=in");

      const pyRes = scaffoldProject({
        name: "groq-py",
        model: "groq/llama-3.3-70b-versatile",
        targetDir: path.join(tmpRoot, "groq-py"),
        lang: "py"
      });
      const agentPy = fs.readFileSync(path.join(pyRes.projectDir, "agent.py"), "utf-8");
      expect(agentPy).toContain('llm = "groq/llama-3.3-70b-versatile"');
      expect(agentPy).toContain('"GROQ_API_KEY"');

      const shortRes = scaffoldProject({
        name: "short-ts",
        model: "sarvam/sarvam-105b",
        targetDir: path.join(tmpRoot, "short-ts"),
        lang: "ts",
        shorthand: true
      });
      const shortTs = fs.readFileSync(path.join(shortRes.projectDir, "agent.ts"), "utf-8");
      expect(shortTs).toContain('L = "sarvam/sarvam-105b"');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test("Framework version engine validates SemVer, enforces minLiateVersion, and reports runtime metadata", () => {
    expect(isValidSemver(VERSION)).toBe(true);
    expect(isValidSemver("0.5.0-beta.1+build.7")).toBe(true);
    expect(isValidSemver("0.5")).toBe(false);
    expect(parseSemver("v1.2.3-rc.2")?.minor).toBe(2);

    expect(compareSemver("0.5.0-alpha.1", "0.5.0-alpha.2")).toBe(-1);
    expect(compareSemver("0.5.0-alpha.1", "0.5.0")).toBe(-1);
    expect(compareSemver("0.5.0", "0.4.9")).toBe(1);
    expect(satisfiesMinVersion("0.4.0", VERSION)).toBe(true);
    expect(satisfiesVersionRange("0.5.2", "^0.5.0")).toBe(true);
    expect(satisfiesVersionRange("1.0.0", ">=0.5.0 <1.0.0")).toBe(false);

    expect(() => assertMinVersion(">=0.5.0 <1.0.0", "test-agent", VERSION)).not.toThrow();
    expect(() => assertMinVersion("99.0.0", "future-agent", VERSION)).toThrow("[Liate Version Error]");

    const info = getVersionInfo();
    expect(info.version).toBe(VERSION);
    expect(info.runtime).toBe("bun");
    expect(getUserAgent("test")).toContain(`OpenLiate/${VERSION} test (`);
    expect(formatVersionBanner(true)).toContain(`Liate v${VERSION}`);

    const okMod = AUM.parse({
      llm: "sarvam/sarvam-105b",
      agent: { name: "compat-agent", minLiateVersion: ">=0.5.0 <1.0.0" }
    });
    expect((okMod.A as any).minLiateVersion).toBe(">=0.5.0 <1.0.0");

    expect(() =>
      AUM.parse({
        llm: "sarvam/sarvam-105b",
        agent: { name: "future-req-agent", minLiateVersion: "99.0.0" }
      })
    ).toThrow("[Liate Version Error]");

    const card = buildAgentCard({ L: "sarvam/sarvam-105b", A: { name: "a2a-ver-agent" } });
    expect(card.version).toBe(VERSION);
  });

  test("AUM JSON Schema and OpenAPI 3.1 specs are valid and cover canonical + shorthand styles", () => {
    const schema = generateAumJsonSchema();
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(schema.$id).toBe(AUM_SCHEMA_ID);
    expect(schema.properties.llm).toBeDefined();
    expect(schema.properties.L).toBeDefined();
    expect(schema.properties.LLM).toBeDefined();
    expect(schema.properties.$schema).toBeDefined();
    expect(schema.anyOf).toHaveLength(3);

    const repoRoot = path.resolve(import.meta.dir, "../../..");
    const schemaPath = fs.existsSync(path.resolve(process.cwd(), "liate.schema.json"))
      ? path.resolve(process.cwd(), "liate.schema.json")
      : path.resolve(repoRoot, "liate.schema.json");
    const diskSchema = JSON.parse(fs.readFileSync(schemaPath, "utf-8"));
    expect(diskSchema).toEqual(schema);

    const agentJsonPath = fs.existsSync(path.resolve(process.cwd(), "agent.json"))
      ? path.resolve(process.cwd(), "agent.json")
      : path.resolve(repoRoot, "agent.json");
    const rootAgentJson = fs.readFileSync(agentJsonPath, "utf-8");
    const parsedRoot = AUM.parse(rootAgentJson);
    expect((parsedRoot as any).$schema).toBe("./liate.schema.json");
    expect((parsedRoot.A as any).name).toBe("agentyaan");

    const fullOpenApi = generateOpenApiSpec({ serverUrl: "https://api.example.com/", runtimeMode: "full" });
    expect(fullOpenApi.openapi).toBe("3.1.0");
    expect(fullOpenApi.servers[0].url).toBe("https://api.example.com");
    expect(fullOpenApi.paths["/run"]).toBeDefined();
    expect(fullOpenApi.paths["/dag/resume"]).toBeDefined();
    expect(fullOpenApi.paths["/openapi.json"]).toBeDefined();
    expect(fullOpenApi.components.schemas.AgentModule.properties.llm).toBeDefined();
  });
});
