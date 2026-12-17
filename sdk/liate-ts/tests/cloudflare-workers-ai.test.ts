import { describe, expect, test } from "bun:test";
import {
  getProvider,
  listProviders,
  normalizeModelConfig,
  HubResolver,
  resolveCloudflareBaseUrl,
  LLMRouter
} from "@/liate";
import { createEdgeApp } from "@/runtime/wasm";

describe("Layer [L] Cloudflare Workers AI & AI Gateway", () => {
  test("registers cloudflare provider and auto-detects @cf/ and @hf/ model prefixes", () => {
    const ids = listProviders().map((p) => p.id);
    expect(ids).toContain("cloudflare");

    const provider = getProvider("cloudflare");
    expect(provider?.name).toBe("Cloudflare Workers AI");
    expect(provider?.envKeys).toEqual([
      "CLOUDFLARE_API_TOKEN",
      "CLOUDFLARE_API_KEY",
      "CF_AIG_TOKEN"
    ]);

    expect(normalizeModelConfig("@cf/meta/llama-3.1-8b-instruct")).toEqual({
      provider: "cloudflare",
      model: "@cf/meta/llama-3.1-8b-instruct"
    });
    expect(normalizeModelConfig("cloudflare/@cf/deepseek-ai/deepseek-v4.1-flash-1214")).toEqual({
      provider: "cloudflare",
      model: "@cf/deepseek-ai/deepseek-v4.1-flash-1214"
    });
    expect(normalizeModelConfig("@hf/mistral/mistral-7b-instruct-v0.2")).toEqual({
      provider: "cloudflare",
      model: "@hf/mistral/mistral-7b-instruct-v0.2"
    });
  });

  test("resolves Workers AI v1, AI Gateway compat, and explicit baseUrl cleanly", () => {
    expect(resolveCloudflareBaseUrl({})).toBe(
      "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/ai/v1"
    );

    expect(resolveCloudflareBaseUrl({ CLOUDFLARE_ACCOUNT_ID: "acct_123" })).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acct_123/ai/v1"
    );

    expect(
      resolveCloudflareBaseUrl({
        CLOUDFLARE_ACCOUNT_ID: "acct_123",
        CLOUDFLARE_AI_GATEWAY_ID: "liate-gw"
      })
    ).toBe("https://gateway.ai.cloudflare.com/v1/acct_123/liate-gw/compat");

    expect(
      resolveCloudflareBaseUrl({
        CLOUDFLARE_ACCOUNT_ID: "acct_123",
        CLOUDFLARE_BASE_URL: "https://custom-ai.liate.dev/v1/"
      })
    ).toBe("https://custom-ai.liate.dev/v1");

    const hub = HubResolver.loadLLM("cloudflare");
    expect(hub.provider).toBe("cloudflare");
    expect(hub.features.tool_calling).toBe(true);
    expect(hub.features.streaming).toBe(true);
  });

  test("executes native Cloudflare env.AI binding without any API key (single-turn & tool loop)", async () => {
    const calls: Array<{ model: string; input: Record<string, any> }> = [];
    let turn = 0;

    const mockEnvAi = {
      run: async (model: string, input: Record<string, any>) => {
        calls.push({ model, input });
        turn += 1;
        if (turn === 1) {
          return {
            response: "",
            tool_calls: [{ name: "calculator", arguments: { expression: "21 + 21" } }],
            usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }
          };
        }
        return {
          response: "Answer is 42 via Cloudflare Workers AI (0 external keys).",
          usage: { prompt_tokens: 35, completion_tokens: 12, total_tokens: 47 }
        };
      }
    };

    const edgeApp = createEdgeApp({
      defaultSpec: {
        L: "cloudflare/@cf/meta/llama-3.1-8b-instruct",
        I: { memory: "ephemeral" },
        A: { name: "cf-neuron-agent", maxSteps: 4 },
        T: ["builtin:math"],
        E: {}
      }
    });

    const req = new Request("http://localhost/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Compute 21 + 21" })
    });

    const res = await edgeApp.fetch(req, { AI: mockEnvAi });
    expect(res.status).toBe(200);
    const data: any = await res.json();

    expect(data.success).toBe(true);
    expect(data.output).toContain("42");
    expect(data.totalSteps).toBe(2);
    expect(calls.length).toBe(2);
    expect(calls[0]?.model).toBe("@cf/meta/llama-3.1-8b-instruct");
    expect(calls[0]?.input.tools?.length).toBeGreaterThan(0);
  });

  test("streams SSE tokens via native Cloudflare env.AI binding on POST /stream", async () => {
    const encoder = new TextEncoder();
    const mockEnvAi = {
      run: async (_model: string, _input: Record<string, any>) =>
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"response":"Hello "}\n\n'));
            controller.enqueue(encoder.encode('data: {"response":"Neurons!"}\n\n'));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          }
        })
    };

    const edgeApp = createEdgeApp({
      defaultSpec: {
        L: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
        I: {},
        A: { name: "cf-stream-agent", maxSteps: 2 },
        T: [],
        E: {}
      }
    });

    const req = new Request("http://localhost/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Say hello" })
    });

    const res = await edgeApp.fetch(req, { AI: mockEnvAi });
    expect(res.status).toBe(200);
    const sseBody = await res.text();
    expect(sseBody).toContain("event: start");
    expect(sseBody).toContain("Hello Neurons!");
    expect(sseBody).toContain("event: done");
  });

  test("throws clear actionable error if REST path lacks CLOUDFLARE_ACCOUNT_ID and env.AI", async () => {
    const prevAcct = process.env.CLOUDFLARE_ACCOUNT_ID;
    const prevGw = process.env.CLOUDFLARE_AI_GATEWAY_ID;
    const prevBase = process.env.CLOUDFLARE_BASE_URL;
    try {
      delete process.env.CLOUDFLARE_ACCOUNT_ID;
      delete process.env.CLOUDFLARE_AI_GATEWAY_ID;
      delete process.env.CLOUDFLARE_BASE_URL;
      await expect(
        LLMRouter.chat(
          [{ role: "user", content: "ping" }],
          { model: "cloudflare/@cf/meta/llama-3.1-8b-instruct" }
        )
      ).rejects.toThrow("CLOUDFLARE_ACCOUNT_ID");
    } finally {
      if (prevAcct !== undefined) process.env.CLOUDFLARE_ACCOUNT_ID = prevAcct;
      if (prevGw !== undefined) process.env.CLOUDFLARE_AI_GATEWAY_ID = prevGw;
      if (prevBase !== undefined) process.env.CLOUDFLARE_BASE_URL = prevBase;
    }
  });
});
