/**
 * OpenLiate WebAssembly & Edge Fetch Runtime (`wasm.ts`)
 *
 * Pure Web-Standard Hono runtime with ZERO `node:*` or `bun:*` imports
 * (targets Fastly Compute WASM, Cloudflare Workers, Deno Deploy, and browser edge isolates).
 */
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { generateAumJsonSchema, generateOpenApiSpec } from "@/core/schema";
import { getVersionInfo, VERSION } from "@/core/version";
import type { AgentRunResult, AgentStep, AgentTool, ToolCall, ToolResult } from "@/layers/agent/types";
import type { AgentSpec, MultiModelMap } from "@/core/spec";
import { isMultiModelMap, resolveModelTag } from "@/core/spec";
import { LLMRouter, type LlmMessage } from "@/layers/llm/model";
import { resolveCloudflareBaseUrl } from "@/layers/llm/providers/cloudflare";
import { StructuredOutputResolver } from "@/layers/agent/schema/structured";
import { buildAgentCard } from "@/layers/agent/a2a/card";
import { ContextManager } from "@/layers/integration/context/context";
import { resolveBuiltinTool } from "@/layers/tools/builtin/registry";
import { createApiTool } from "@/layers/tools/api/builder";
import { resolveApiToolPreset } from "@/layers/tools/api/registry";
import { runWithSandboxTimeout } from "@/layers/environment/sandbox/guard";

export interface EdgeRuntimeOptions {
  defaultSpec?: Record<string, any>;
  tools?: AgentTool[];
  env?: Record<string, string | undefined>;
}

function normalizeEdgeModule(raw: Record<string, any>): {
  L: any;
  I: Record<string, any>;
  A: Record<string, any>;
  T: any;
  E: Record<string, any>;
} {
  const L = raw.L ?? raw.LLM ?? raw.llm;
  const I = raw.I ?? raw.Integration ?? raw.integration ?? {};
  const rawA = raw.A ?? raw.Agent ?? raw.agent ?? { name: "liate-edge-agent" };
  const A = typeof rawA === "string" ? { name: rawA } : { name: "liate-edge-agent", ...rawA };
  const T = raw.T ?? raw.Tools ?? raw.tools ?? [];
  const E = raw.E ?? raw.Environment ?? raw.environment ?? {};
  return { L, I, A, T, E };
}

function resolveEdgeEnv(
  declaredE: Record<string, any>,
  runtimeEnv: Record<string, string | undefined> = {},
  explicitKeys: Record<string, string> = {}
): Record<string, string> {
  const procEnv = typeof process !== "undefined" && process.env ? process.env : {};
  const merged = { ...procEnv, ...runtimeEnv, ...explicitKeys };
  const out: Record<string, string> = {};

  for (const [k, v] of Object.entries(declaredE || {})) {
    if (k === "logs" && typeof v !== "string") continue;
    if (typeof v === "string" && v.startsWith("$")) {
      const varName = v.slice(1);
      if (merged[varName] !== undefined) out[k] = String(merged[varName]);
    } else if (v !== undefined) {
      out[k] = String(v);
    }
  }
  for (const [k, v] of Object.entries(explicitKeys || {})) {
    if (v !== undefined) out[k] = String(v);
  }
  return out;
}

function resolveEdgeTools(
  rawT: any,
  resolvedEnv: Record<string, string>,
  extraTools: AgentTool[] = []
): AgentTool[] {
  const tools: AgentTool[] = [...extraTools];
  const items = Array.isArray(rawT) ? rawT : [];

  for (const item of items) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.toLowerCase().startsWith("builtin:")) {
        tools.push(...resolveBuiltinTool(trimmed));
      } else if (trimmed.toLowerCase().startsWith("api:")) {
        const preset = resolveApiToolPreset(trimmed);
        if (!preset) {
          throw new Error(`[Liate Edge Error]: API preset '${trimmed}' not registered.`);
        }
        tools.push(createApiTool(preset, resolvedEnv));
      }
    } else if (item && typeof item === "object") {
      if (typeof item.name === "string" && typeof item.execute === "function") {
        tools.push(item as AgentTool);
      } else if (item.type === "api" && item.url && item.name) {
        tools.push(createApiTool(item, resolvedEnv));
      }
    }
  }
  return tools;
}

function resolveEdgeModel(rawL: any, modelTag?: string): { model: string; apiKey?: string; modelExtra: Record<string, any> } {
  if (!rawL) {
    throw new Error("[Liate Edge Error]: Missing required Layer [L] model definition. OpenLiate never hardcodes silent model defaults.");
  }
  const entry = isMultiModelMap(rawL)
    ? resolveModelTag(rawL as MultiModelMap, modelTag)
    : rawL;

  if (typeof entry === "string") {
    return { model: entry, modelExtra: {} };
  }
  if (entry && typeof entry === "object" && entry.model) {
    const { model, apiKey, ...rest } = entry as Record<string, any>;
    const fullModel = entry.provider && !String(model).includes("/") ? `${entry.provider}/${model}` : String(model);
    return { model: fullModel, apiKey, modelExtra: rest };
  }
  throw new Error("[Liate Edge Error]: Invalid Layer [L] specification.");
}

async function runEdgeReAct(
  input: string,
  specRaw: Record<string, any>,
  options: Record<string, any> = {},
  runtimeEnv: Record<string, string | undefined> = {},
  extraTools: AgentTool[] = [],
  explicitKeys: Record<string, string> = {},
  aiBinding?: { run: (model: string, input: Record<string, any>) => Promise<any> }
): Promise<AgentRunResult> {
  const startTime = Date.now();
  const mod = normalizeEdgeModule(specRaw);
  const envMap = resolveEdgeEnv(mod.E, runtimeEnv, explicitKeys);
  const { model, apiKey: lKey, modelExtra } = resolveEdgeModel(mod.L, options.modelTag);
  const activeModel = options.model || model;
  const maxSteps = options.maxSteps ?? mod.A.maxSteps ?? 10;
  const tools = resolveEdgeTools(mod.T, envMap, extraTools);
  const toolMap = new Map(tools.map((t) => [t.name, t]));
  const formattedTools = tools.length > 0
    ? tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters || { type: "object", properties: {} }
        }
      }))
    : undefined;

  const mergedCtx = ContextManager.merge(mod.I?.context, options.context);
  const ctxBlock = ContextManager.format(mergedCtx);
  const basePrompt =
    options.systemPrompt ||
    `You are ${mod.A.name}.\nYour intent: ${mod.A.intent || "Autonomous AI Agent"}.${ctxBlock}`;
  const outputSchema = options.outputSchema ?? mod.A.outputSchema;
  const systemInstruction = outputSchema
    ? basePrompt + StructuredOutputResolver.buildInstruction(outputSchema)
    : basePrompt;

  const messages: LlmMessage[] = [
    { role: "system", content: systemInstruction },
    { role: "user", content: input }
  ];

  const steps: AgentStep[] = [];
  let usedModel = activeModel;
  let finalText = "";
  let finalData: any;
  let finalThought: string | undefined;
  let finishReason: AgentRunResult["finishReason"] = "max_steps_reached";

  const providerKey =
    options.apiKey ||
    lKey ||
    envMap[Object.keys(envMap).find((k) => k.endsWith("_API_KEY") || k.endsWith("_API_TOKEN")) || ""] ||
    undefined;

  const isCloudflareTarget =
    activeModel.toLowerCase().startsWith("cloudflare/") ||
    activeModel.toLowerCase().startsWith("@cf/") ||
    activeModel.toLowerCase().startsWith("@hf/");
  const cfMergedEnv = { ...runtimeEnv, ...envMap, ...explicitKeys };
  const cfBaseUrl =
    isCloudflareTarget &&
    !options.baseUrl &&
    (cfMergedEnv.CLOUDFLARE_BASE_URL || cfMergedEnv.CLOUDFLARE_ACCOUNT_ID)
      ? resolveCloudflareBaseUrl(cfMergedEnv)
      : undefined;

  for (let step = 1; step <= maxSteps; step++) {
    const resp = await LLMRouter.chat(messages, {
      ...modelExtra,
      model: activeModel,
      ...(cfBaseUrl ? { baseUrl: cfBaseUrl } : {}),
      ...(isCloudflareTarget && aiBinding ? { aiBinding } : {}),
      maxTokens: options.maxTokens,
      temperature: options.temperature ?? 0.2,
      tools: formattedTools,
      apiKey: providerKey,
      stream: options.stream ?? Boolean(options.onToken || options.onReasoningToken),
      onToken: options.onToken,
      onReasoningToken: options.onReasoningToken
    });

    usedModel = resp.model || usedModel;
    if (resp.reasoningContent) finalThought = resp.reasoningContent;

    const toolCalls: ToolCall[] = resp.toolCalls || [];
    if (toolCalls.length === 0) {
      finalText = resp.text;
      finishReason = "stop";
      if (outputSchema) {
        const validation = StructuredOutputResolver.validate(finalText, outputSchema);
        if (validation.success) {
          finalData = validation.data;
          finalText = validation.normalizedText;
        } else {
          finishReason = "error";
          finalText = `Structured output validation failed: ${validation.error}`;
        }
      }
      const stepObj: AgentStep = { step, thought: resp.reasoningContent, output: finalText, timestamp: Date.now() };
      steps.push(stepObj);
      options.onStep?.(stepObj);
      break;
    }

    messages.push({
      role: "assistant",
      content: resp.text || "",
      ...(resp.reasoningContent ? { reasoning_content: resp.reasoningContent } : {}),
      tool_calls: toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: JSON.stringify(tc.arguments) }
      }))
    });

    const toolResults: ToolResult[] = [];
    for (const tc of toolCalls) {
      const tool = toolMap.get(tc.name);
      let resStr: string;
      if (!tool) {
        resStr = `Error: Tool '${tc.name}' not found.`;
      } else {
        try {
          const out = options.sandboxTimeoutMs > 0
            ? await runWithSandboxTimeout(
                () => tool.execute(tc.arguments, { agentName: mod.A.name, intent: mod.A.intent || "", state: {} }),
                options.sandboxTimeoutMs,
                `Tool '${tc.name}'`
              )
            : await tool.execute(tc.arguments, { agentName: mod.A.name, intent: mod.A.intent || "", state: {} });
          resStr = typeof out === "string" ? out : JSON.stringify(out);
        } catch (err: any) {
          resStr = `Error executing tool '${tc.name}': ${err?.message || err}`;
        }
      }
      toolResults.push({ toolCallId: tc.id, toolName: tc.name, result: resStr });
      messages.push({ role: "tool", name: tc.name, tool_call_id: tc.id, content: resStr });
    }

    const stepObj: AgentStep = {
      step,
      thought: resp.reasoningContent,
      toolCalls,
      toolResults,
      timestamp: Date.now()
    };
    steps.push(stepObj);
    options.onStep?.(stepObj);
  }

  return {
    text: finalText,
    data: finalData,
    thought: finalThought,
    steps,
    totalSteps: steps.length,
    model: usedModel,
    agentVersion: mod.A.version,
    durationMs: Date.now() - startTime,
    finishReason
  };
}

/**
 * Builds a pure Web-Standard Hono app for Fastly Compute WASM, Cloudflare Workers, or Deno Deploy.
 */
export function createEdgeApp(edgeOptions: EdgeRuntimeOptions = {}): Hono {
  const edgeApp = new Hono();
  edgeApp.use("*", cors());

  edgeApp.get("/health", (c) => {
    const info = getVersionInfo();
    return c.json({
      status: "ok",
      framework: "Liate",
      runtime: info.runtime === "edge-wasm" || info.runtime === "fastly-compute" || info.runtime === "cloudflare-workers" ? info.runtime : "edge-wasm",
      runtimeHost: info.runtime,
      runtimeVersion: info.runtimeVersion,
      version: VERSION,
      specVersion: info.specVersion,
      protocols: info.protocols,
      timestamp: new Date().toISOString()
    });
  });

  edgeApp.get("/schema", (c) => c.json(generateAumJsonSchema()));

  edgeApp.get("/openapi.json", (c) => {
    const origin = new URL(c.req.url).origin;
    return c.json(generateOpenApiSpec({ serverUrl: origin, runtimeMode: "edge-wasm" }));
  });

  const handleModels = async (c: any) => {
    const provider = c.req.query("provider");
    const models = await LLMRouter.listModels(provider);
    return c.json({ object: "list", data: models });
  };
  edgeApp.get("/models", handleModels);
  edgeApp.get("/v1/models", handleModels);
  edgeApp.get("/api/v1/models", handleModels);

  const handleCard = (c: any) => {
    const raw = edgeOptions.defaultSpec;
    if (!raw) {
      return c.json({ error: "No defaultSpec configured on Edge runtime." }, 404);
    }
    const mod = normalizeEdgeModule(raw);
    const origin = new URL(c.req.url).origin;
    const card = buildAgentCard(mod as unknown as AgentSpec, origin);
    return c.json(card);
  };
  edgeApp.get("/.well-known/agent-card.json", handleCard);
  edgeApp.get("/.well-known/agent.json", handleCard);

  edgeApp.post("/run", async (c) => {
    const start = Date.now();
    try {
      const body = await c.req.json<Record<string, any>>();
      const input = body.input || body.prompt || body.message;
      const spec = body.spec || body.module || edgeOptions.defaultSpec;
      if (!input || typeof input !== "string") {
        return c.json({ success: false, error: "Missing or invalid 'input' parameter" }, 400);
      }
      if (!spec || typeof spec !== "object") {
        return c.json({ success: false, error: "Missing 'spec' / 'module' in request body or EdgeRuntimeOptions.defaultSpec" }, 400);
      }
      const rawEnv = (c.env as Record<string, any>) || {};
      const aiBinding =
        rawEnv.AI && typeof rawEnv.AI.run === "function" ? rawEnv.AI : undefined;
      const envBindings: Record<string, string | undefined> = { ...(edgeOptions.env || {}) };
      for (const [k, v] of Object.entries(rawEnv)) {
        if (typeof v === "string") envBindings[k] = v;
      }
      const result = await runEdgeReAct(input, spec, body.options, envBindings, edgeOptions.tools, body.keys, aiBinding);
      return c.json({
        success: true,
        output: result.text,
        thought: result.thought,
        steps: result.steps,
        totalSteps: result.totalSteps,
        model: result.model,
        finishReason: result.finishReason,
        durationMs: Date.now() - start
      });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || "Edge execution failed", durationMs: Date.now() - start }, 500);
    }
  });

  edgeApp.post("/stream", async (c) => {
    let body: any = {};
    try {
      body = await c.req.json();
    } catch {
      return c.json({ success: false, error: "Invalid JSON body" }, 400);
    }
    const input = body.input || body.prompt || body.message;
    const spec = body.spec || body.module || edgeOptions.defaultSpec;
    if (!input || typeof input !== "string") {
      return c.json({ success: false, error: "Missing 'input' parameter" }, 400);
    }
    if (!spec || typeof spec !== "object") {
      return c.json({ success: false, error: "Missing 'spec' / 'module'" }, 400);
    }
    const rawEnv = (c.env as Record<string, any>) || {};
    const aiBinding =
      rawEnv.AI && typeof rawEnv.AI.run === "function" ? rawEnv.AI : undefined;
    const envBindings: Record<string, string | undefined> = { ...(edgeOptions.env || {}) };
    for (const [k, v] of Object.entries(rawEnv)) {
      if (typeof v === "string") envBindings[k] = v;
    }

    return streamSSE(c, async (stream) => {
      try {
        await stream.writeSSE({ event: "start", data: JSON.stringify({ status: "started", runtime: "edge-wasm" }) });
        const result = await runEdgeReAct(
          input,
          spec,
          {
            ...(body.options || {}),
            stream: true,
            onToken: async (chunk: string) => {
              await stream.writeSSE({ event: "token", data: JSON.stringify({ text: chunk }) });
            },
            onStep: async (s: AgentStep) => {
              await stream.writeSSE({ event: "step", data: JSON.stringify(s) });
            }
          },
          envBindings,
          edgeOptions.tools,
          body.keys,
          aiBinding
        );
        await stream.writeSSE({ event: "message", data: JSON.stringify({ text: result.text, thought: result.thought }) });
        await stream.writeSSE({
          event: "done",
          data: JSON.stringify({ totalSteps: result.totalSteps, durationMs: result.durationMs, model: result.model, finishReason: result.finishReason })
        });
      } catch (err: any) {
        await stream.writeSSE({ event: "error", data: JSON.stringify({ error: err?.message || "Edge stream failed" }) });
      }
    });
  });

  return edgeApp;
}

export const wasmApp = createEdgeApp();

declare const addEventListener: ((type: string, handler: (event: any) => void) => void) | undefined;

if (typeof addEventListener === "function") {
  try {
    addEventListener("fetch", (event: any) => {
      event.respondWith(wasmApp.fetch(event.request));
    });
  } catch {
    // Environments where global addEventListener rejects 'fetch' use export default.fetch
  }
}

if (
  typeof (globalThis as any).Deno !== "undefined" &&
  typeof (globalThis as any).Deno.serve === "function" &&
  Boolean((import.meta as any).main)
) {
  (globalThis as any).Deno.serve(wasmApp.fetch);
}

export default {
  fetch(request: Request, env?: any, ctx?: any) {
    return wasmApp.fetch(request, env, ctx);
  }
};
