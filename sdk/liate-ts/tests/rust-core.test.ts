import { describe, expect, it } from "bun:test";
import {
  isRustEngineLoaded,
  rustAumNormalize,
  rustAumParse,
  rustAumResolveEnvironment,
  rustAumValidateDag,
  rustOmExtractJson,
  rustOmPrepareRun,
  rustOmRedactValue
} from "../src/core/rust-bridge";
import { AUM } from "../src/core/aum";
import { validateDAG } from "../src/layers/agent/orchestration/dag";
import { redactLogData } from "../src/layers/environment/logs";
import { StructuredOutputResolver } from "../src/layers/agent/schema/structured";

describe("Rust Core Engine (liate-aum + liate-om via liate.wasm)", () => {
  it("loads compiled liate.wasm natively in Bun/Node", () => {
    expect(isRustEngineLoaded()).toBe(true);
  });

  it("parses declarative TypeScript OOP classes statically with oxc_parser (zero eval)", () => {
    const tsSource = `
      import { liate } from "@openliate/liate";
      export class StaticRustAgent extends liate {
        public llm = "cloudflare/@cf/google/gemma-4-26b-a4b-it";
        public agent = {
          name: "StaticRustAgent",
          intent: "Verify zero-eval oxc_parser extraction",
          maxSteps: 7
        };
        public tools = ["mcp:agentmail:list_inboxes"];
        public environment = {
          CF_KEY: "$CF_API_KEY"
        };
      }
    `;

    const direct = rustAumParse(tsSource);
    expect(direct?.ok).toBe(true);
    if (direct && direct.ok) {
      expect(direct.data.L).toBe("cloudflare/@cf/google/gemma-4-26b-a4b-it");
      expect(direct.data.A.name).toBe("StaticRustAgent");
      expect(direct.data.A.maxSteps).toBe(7);
      expect(direct.data.T).toEqual(["mcp:agentmail:list_inboxes"]);
    }

    const sdkParsed = AUM.parse(tsSource);
    expect(sdkParsed.L).toBe("cloudflare/@cf/google/gemma-4-26b-a4b-it");
    expect((sdkParsed.A as any).name).toBe("StaticRustAgent");
  });

  it("signals dynamic V8 instantiation cleanly when TS class contains runtime arrows/Step instances", () => {
    const dynamicTs = `
      class DynamicAgent extends liate {
        llm = "vercel/google/gemini-2.5-flash-lite";
        agent = {
          name: "DynamicAgent",
          workflow: [new Step("run", async () => "ok")]
        };
      }
    `;
    const direct = rustAumParse(dynamicTs);
    expect(direct?.ok).toBe(false);
    if (direct && !direct.ok) {
      expect(direct.dynamicRequired).toBe(true);
    }

    const parsed = AUM.parse(dynamicTs);
    expect((parsed.A as any).name).toBe("DynamicAgent");
    expect(Array.isArray((parsed.A as any).workflow)).toBe(true);
  });

  it("normalizes and resolves environment variables through Rust AUM", () => {
    const norm = rustAumNormalize({
      llm: "neon/deepseek-v4.1-flash",
      agent: "EnvAgent",
      environment: { TOKEN: "$TEST_RUST_TOKEN", PLAIN: "42" }
    });
    expect(norm?.L).toBe("neon/deepseek-v4.1-flash");
    expect(norm?.A?.name).toBe("EnvAgent");

    const envRes = rustAumResolveEnvironment(norm!, { TEST_RUST_TOKEN: "nt_live_abc123456" });
    expect(envRes?.E?.TOKEN).toBe("nt_live_abc123456");
    expect(envRes?.E?.PLAIN).toBe("42");

    const sdkModule = AUM.parse({
      L: "neon/deepseek-v4.1-flash",
      A: { name: "EnvSdkAgent" },
      E: { TOKEN: "$TEST_RUST_TOKEN", logs: { level: "debug" } }
    });
    const sdkEnv = AUM.resolveEnvironment(sdkModule, { TEST_RUST_TOKEN: "sec_99887766" });
    expect(sdkEnv.E.TOKEN).toBe("sec_99887766");
  });

  it("validates DAG topological waves and rejects cycles in Rust AUM", () => {
    const topo = rustAumValidateDag({
      nodes: {
        fetch: {},
        analyze: { dependsOn: ["fetch"] },
        summarize: { dependsOn: ["fetch"] },
        report: { dependsOn: ["analyze", "summarize"] }
      }
    });
    expect(topo?.waves.length).toBe(3);
    expect(topo?.waves[0]).toEqual(["fetch"]);
    expect(new Set(topo?.waves[1])).toEqual(new Set(["analyze", "summarize"]));
    expect(topo?.waves[2]).toEqual(["report"]);
    expect(topo?.terminals).toEqual(["report"]);

    expect(() =>
      validateDAG({
        nodes: { a: { dependsOn: ["b"] }, b: { dependsOn: ["a"] } }
      })
    ).toThrow("[Liate DAG Error]");
  });

  it("redacts secrets, prepares run plans, and extracts fenced JSON via Rust OM", () => {
    const plan = rustOmPrepareRun(
      {
        llm: { default: "sarvam/sarvam-m", fast: "cloudflare/@cf/google/gemma-4-26b-a4b-it" },
        agent: { name: "OmRustAgent", maxSteps: 999 },
        environment: { API_KEY: "$RUST_SECRET", PUBLIC: "ok" }
      },
      { RUST_SECRET: "vck_live_secret_token_98765" },
      "fast"
    );
    expect(plan?.model).toBe("cloudflare/@cf/google/gemma-4-26b-a4b-it");
    expect(plan?.maxSteps).toBe(100);
    expect(plan?.secretValues).toContain("vck_live_secret_token_98765");

    const redacted = rustOmRedactValue(
      {
        header: "Bearer vck_live_secret_token_98765",
        apiKey: "super_private_value",
        custom: "contains vck_live_secret_token_98765 inline"
      },
      ["vck_live_secret_token_98765"]
    );
    expect(redacted?.header).not.toContain("vck_live_secret_token_98765");
    expect(redacted?.apiKey).not.toContain("super_private_value");
    expect(redacted?.custom).not.toContain("vck_live_secret_token_98765");

    const sdkLogRedacted = redactLogData(
      { Authorization: "Bearer sk_live_1234567890", safe: "hello" },
      []
    );
    expect(sdkLogRedacted.Authorization).not.toContain("sk_live_1234567890");
    expect(sdkLogRedacted.safe).toBe("hello");

    const extracted = rustOmExtractJson<{ status: string }>(
      "Sure! Here is your JSON:\n```json\n{\"status\":\"ready\"}\n```"
    );
    expect(extracted?.ok).toBe(true);
    if (extracted && extracted.ok) {
      expect(extracted.data.status).toBe("ready");
    }

    const schemaCheck = StructuredOutputResolver.validate<{ status: string }>(
      "Result:\n```json\n{\"status\":\"ok\"}\n```",
      { type: "object", required: ["status"] }
    );
    expect(schemaCheck.success).toBe(true);
  });
});
