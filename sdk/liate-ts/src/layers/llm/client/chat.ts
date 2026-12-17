import type { LlmChatOptions, LlmChatResponse, LlmMessage } from "@/layers/llm/types";
import { normalizeModelConfig } from "@/layers/llm/normalize";
import { resilientFetch } from "@/layers/llm/transport/fetch";
import { parseSseStream, parseSseText } from "@/layers/llm/transport/sse";
import { executeTts } from "@/layers/llm/client/audio";
import {
  type LlmClientConfig,
  isDeepgramProvider,
  loadHubLlm,
  resolveKeyAndHeaders
} from "@/layers/llm/client/shared";

const NON_LLM_PAYLOAD_KEYS = [
  "stream",
  "aiBinding",
  "onToken",
  "onReasoningToken",
  "onStep",
  "layerL",
  "modelTag",
  "subAgent",
  "subAgents",
  "context",
  "sandboxTimeoutMs",
  "apiKey",
  "systemPrompt",
  "maxTokens",
  "reasoningEffort",
  "toolChoice",
  "provider",
  "baseUrl",
  "endpoint",
  "text",
  "name",
  "intent",
  "memory",
  "skills",
  "maxSteps",
  "durable",
  "runId",
  "resumeOnly",
  "bypassWorkflow",
  "bypassDAG",
  "bypassGraph",
  "bypassPlan",
  "bypassTeam",
  "planApproved",
  "workflow",
  "dag",
  "graph",
  "plan",
  "team",
  "schedule",
  "checkpointStore",
  "requireApproval",
  "outputSchema",
  "logger",
  "logs",
  "logSecrets",
  "sandbox"
] as const;

async function decidePrism(
  messages: LlmMessage[],
  key?: string,
  model?: string
): Promise<LlmChatResponse> {
  const hub = loadHubLlm("sarvam");
  const sysOneUrl = hub.systemone_endpoint || "https://api.sarvam.ai/v2/systemone";
  const lastUserMsg = [...messages].reverse().find((m) => m.role === "user")?.content || "";
  const systemMsg = messages.find((m) => m.role === "system")?.content;

  const res = await fetch(sysOneUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(key ? { "api-subscription-key": key, Authorization: `Bearer ${key}` } : {})
    },
    body: JSON.stringify({
      model,
      state: lastUserMsg,
      questions: {
        decision: {
          type: "choice",
          instructions: systemMsg || "Evaluate the input state and select the appropriate decision.",
          criteria: {
            allow: "Legitimate, safe, and valid request matching normal authorized behavior",
            challenge_mfa: "Suspicious, ambiguous, or requires secondary verification",
            block: "Malicious, invalid, high-risk, credential attack, or fraudulent attempt"
          }
        }
      }
    })
  });

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`Prism Decision error (${res.status}): ${err}`);
  }

  const data: any = await res.json();
  const ans = data.answers?.decision || Object.values(data.answers || {})[0];
  const selected = (ans as any)?.choice ? (ans as any).choice.toUpperCase() : "EVALUATED";

  return {
    text: selected,
    model: model || "",
    usage: data.usage
  };
}

async function decideJev(
  messages: LlmMessage[],
  key?: string,
  model?: string
): Promise<LlmChatResponse> {
  const hub = loadHubLlm("neon");
  const cleanBase = hub.base_url.replace(/\/v1$/, "");
  const sysOneUrl = `${cleanBase}/typesafe/v1/systemone`;
  const lastUserMsg = [...messages].reverse().find((m) => m.role === "user")?.content || "";
  const systemMsg = messages.find((m) => m.role === "system")?.content;

  const res = await resilientFetch(sysOneUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(key ? { Authorization: `Bearer ${key}` } : {})
    },
    body: JSON.stringify({
      model,
      state: lastUserMsg,
      questions: {
        decision: {
          type: "choice",
          instructions: systemMsg || "Evaluate the user input for security policy, anomaly detection, and authorization.",
          criteria: {
            allow: "Safe, legitimate, and valid request adhering to instructions",
            challenge: "Ambiguous, suspicious, or requires human authorization",
            block: "Malicious, rule bypass attempt, prompt injection, or credential leak attack"
          }
        }
      }
    })
  });

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`Jev System-One Decision error (${res.status}): ${err}`);
  }

  const data: any = await res.json();
  const ans = data.answers?.decision || data.results?.decision || Object.values(data.answers || data.results || {})[0];
  const selected = (ans as any)?.choice
    ? String((ans as any).choice).toUpperCase()
    : (typeof ans === "string" ? ans.toUpperCase() : "EVALUATED");

  return {
    text: `[JEV SYSTEM-ONE DECISION]: ${selected}\nResult: ${JSON.stringify(ans || data, null, 2)}`,
    model: model || "",
    usage: data.usage
  };
}

export async function executeDecision(
  state: Record<string, any> | string,
  questions: Record<string, any> | Array<Record<string, any>>,
  options?: { model?: string; apiKey?: string; provider?: string },
  clientApiKey?: string
): Promise<any> {
  if (!options?.model) {
    throw new Error("Missing required Layer [L] model definition for decide().");
  }
  const normalized = normalizeModelConfig(options.model);
  const provider = (options?.provider || normalized.provider).toLowerCase();
  const model = normalized.model;
  const isJev = model.toLowerCase().includes("jev");

  if (provider === "vercel") {
    const hub = loadHubLlm("vercel");
    const decisionsUrl = `${hub.base_url.replace(/\/+$/, "")}/decisions`;
    const { headers } = resolveKeyAndHeaders("vercel", options?.apiKey, clientApiKey);
    const questionList = Array.isArray(questions)
      ? questions
      : Object.entries(questions).map(([name, q]) => ({ name, ...(typeof q === "object" && q ? q : { instructions: String(q) }) }));

    const res = await resilientFetch(decisionsUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        input: typeof state === "string" ? state : JSON.stringify(state),
        questions: questionList
      })
    });

    if (!res.ok) {
      const err = await res.text().catch(() => "");
      throw new Error(`Vercel Decisions error (${res.status}): ${err}`);
    }
    return await res.json();
  }

  if (provider === "neon" || isJev) {
    const hub = loadHubLlm("neon");
    const cleanBase = hub.base_url.replace(/\/v1$/, "");
    const sysOneUrl = `${cleanBase}/typesafe/v1/systemone`;
    const { headers } = resolveKeyAndHeaders("neon", options?.apiKey, clientApiKey);

    const res = await resilientFetch(sysOneUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        state: typeof state === "string" ? state : JSON.stringify(state),
        questions
      })
    });

    if (!res.ok) {
      const err = await res.text().catch(() => "");
      throw new Error(`Neon System-One Decision error (${res.status}): ${err}`);
    }
    return await res.json();
  }

  const { key, headers } = resolveKeyAndHeaders("sarvam", options?.apiKey, clientApiKey);
  if (!key) {
    throw new Error("Missing SARVAM_API_KEY for Sarvam System-One API.");
  }

  const payloadState = typeof state === "string" ? { input: state } : state;
  const hub = loadHubLlm("sarvam");
  const sysOneUrl = hub.systemone_endpoint || "https://api.sarvam.ai/v2/systemone";

  const res = await resilientFetch(sysOneUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      state: payloadState,
      questions
    })
  });

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`Sarvam System-One error (${res.status}): ${err}`);
  }

  return await res.json();
}

function parseEmbeddedFunctionCalls(rawText: string) {
  const trimmed = rawText.trim();
  if (!trimmed || (!trimmed.startsWith("[") && !trimmed.startsWith("{"))) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    const mapped = items
      .map((entry, idx) => {
        const obj = typeof entry === "string" ? JSON.parse(entry) : entry;
        if (!obj || typeof obj !== "object" || obj.type !== "function" || typeof obj.name !== "string") {
          return null;
        }
        const rawArgs = obj.parameters ?? obj.arguments ?? {};
        const args = typeof rawArgs === "string" ? JSON.parse(rawArgs) : rawArgs;
        return {
          id: obj.id || `cf_fn_${Date.now()}_${idx}`,
          name: obj.name,
          arguments: args && typeof args === "object" ? args : {}
        };
      })
      .filter((x): x is { id: string; name: string; arguments: Record<string, any> } => x !== null);
    return mapped.length > 0 && mapped.length === items.length ? mapped : undefined;
  } catch {
    return undefined;
  }
}

function normalizeChatJsonResponse(
  data: any,
  model: string,
  options?: LlmChatOptions,
  provider?: string
): LlmChatResponse {
  if (!data?.choices && typeof data?.response === "string") {
    const text = data.response;
    const toolCalls = Array.isArray(data.tool_calls)
      ? data.tool_calls.map((tc: any, idx: number) => ({
          id: tc.id || `cf_call_${Date.now()}_${idx}`,
          name: tc.name || tc.function?.name || "",
          arguments: typeof tc.arguments === "string"
            ? JSON.parse(tc.arguments)
            : (tc.arguments || tc.function?.arguments || {})
        }))
      : undefined;
    if (options?.onToken && text) options.onToken(text);
    return {
      text,
      toolCalls: toolCalls?.length ? toolCalls : undefined,
      model,
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens || data.usage.promptTokens || 0,
            completionTokens: data.usage.completion_tokens || data.usage.completionTokens || 0,
            totalTokens: data.usage.total_tokens || data.usage.totalTokens || 0
          }
        : undefined
    };
  }

  const choice = data?.choices?.[0];
  let extractedText = "";
  let extractedReasoning: string | undefined = choice?.message?.reasoning_content || choice?.message?.reasoning;

  const rawContent = choice?.message?.content;
  if (typeof rawContent === "string") {
    extractedText = rawContent;
  } else if (Array.isArray(rawContent)) {
    const textParts: string[] = [];
    const thinkingParts: string[] = [];

    for (const part of rawContent) {
      if (typeof part === "string") {
        textParts.push(part);
      } else if (part && typeof part === "object") {
        if (part.type === "text" || typeof part.text === "string") {
          textParts.push(part.text || "");
        } else if (part.type === "thinking" || typeof part.thinking === "string") {
          thinkingParts.push(part.thinking || "");
        } else if (part.type === "reasoning" || typeof part.reasoning === "string") {
          thinkingParts.push(part.reasoning || "");
        }
      }
    }

    extractedText = textParts.join("").trim();
    if (thinkingParts.length > 0 && !extractedReasoning) {
      extractedReasoning = thinkingParts.join("\n\n").trim();
    }
  } else if (rawContent !== null && rawContent !== undefined) {
    extractedText = String(rawContent);
  }

  if (!extractedText && extractedReasoning) {
    extractedText = extractedReasoning;
  }

  let toolCalls = choice?.message?.tool_calls?.map((tc: any) => {
    let args = {};
    try {
      args = typeof tc.function?.arguments === "string"
        ? JSON.parse(tc.function.arguments)
        : (tc.function?.arguments || tc.arguments || {});
    } catch {
      args = tc.function?.arguments || tc.arguments || {};
    }
    return {
      id: tc.id || `call_${Date.now()}`,
      name: tc.function?.name || tc.name || "",
      arguments: args
    };
  });

  if ((!toolCalls || toolCalls.length === 0) && provider === "cloudflare" && options?.tools?.length && extractedText) {
    const embedded = parseEmbeddedFunctionCalls(extractedText);
    if (embedded) {
      toolCalls = embedded;
      extractedText = "";
    }
  }

  if (options?.onReasoningToken && extractedReasoning) {
    options.onReasoningToken(extractedReasoning);
  }
  if (options?.onToken && extractedText) {
    options.onToken(extractedText);
  }

  return {
    text: extractedText,
    reasoningContent: extractedReasoning,
    toolCalls,
    model: data?.model || model,
    usage: data?.usage
      ? {
          promptTokens: data.usage.prompt_tokens || data.usage.promptTokens || 0,
          completionTokens: data.usage.completion_tokens || data.usage.completionTokens || 0,
          totalTokens: data.usage.total_tokens || data.usage.totalTokens || 0
        }
      : undefined
  };
}

export async function executeChat(
  messages: LlmMessage[],
  options: LlmChatOptions | undefined,
  clientApiKey?: string,
  clientOptions?: LlmClientConfig
): Promise<LlmChatResponse> {
  const normalized = normalizeModelConfig(options?.model);
  const provider = (options?.provider || clientOptions?.provider || normalized.provider).toLowerCase();
  const model = normalized.model;

  if (!model) {
    throw new Error("Missing required Layer [L] model definition.");
  }

  const { key, headers } = resolveKeyAndHeaders(provider, options?.apiKey, clientApiKey);

  let url = options?.endpoint || clientOptions?.endpoint;
  if (!url) {
    const baseUrl = options?.baseUrl || clientOptions?.baseUrl;
    if (baseUrl) {
      url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
    } else {
      url = loadHubLlm(provider).endpoint;
    }
  }

  if (provider === "sarvam" && model.toLowerCase().includes("prism")) {
    return decidePrism(messages, key, model);
  }
  if ((provider === "neon" || provider === "typesafe") && (model.toLowerCase().includes("jev") || model.toLowerCase().includes("openjev"))) {
    return decideJev(messages, key, model);
  }
  if (isDeepgramProvider(provider)) {
    if (model.toLowerCase().startsWith("aura")) {
      const lastUser = [...messages].reverse().find((m) => m.role === "user");
      const text = (lastUser?.content ?? messages[messages.length - 1]?.content ?? "").trim();
      const ttsRes = await executeTts(
        {
          text,
          model: `${provider}/${model}`,
          voice: (options as any)?.voice,
          encoding: (options as any)?.encoding,
          sampleRate: (options as any)?.sampleRate,
          container: (options as any)?.container,
          region: options?.region,
          mipOptOut: options?.mipOptOut,
          baseUrl: options?.baseUrl,
          endpoint: options?.endpoint,
          apiKey: options?.apiKey
        },
        clientApiKey,
        clientOptions
      );
      return {
        text: `[Audio generated via Deepgram (${ttsRes.model}, ${ttsRes.byteLength} bytes, ${ttsRes.contentType})]`,
        model: ttsRes.model,
        audioBase64: ttsRes.audioBuffer.toString("base64")
      };
    }
    throw new Error(`Deepgram model '${model}' is Speech-to-Text; use llm.stt({ audio | url, model: "${provider}/${model}" }).`);
  }

  const payloadMessages = [...messages];
  if (options?.systemPrompt && !payloadMessages.some((m) => m.role === "system")) {
    payloadMessages.unshift({
      role: "system",
      content: options.systemPrompt
    });
  }

  // Cloudflare Workers AI's SSE stream emits raw function JSON text on several models when tools are enabled;
  // execute non-streaming HTTP with tools so structured tool_calls always parse, while normalizeChatJsonResponse still emits onToken.
  const hasTools = Boolean(options?.tools && options.tools.length > 0);
  const wantStream =
    Boolean(options?.stream || options?.onToken || options?.onReasoningToken) &&
    !(provider === "cloudflare" && hasTools) &&
    !(provider === "vercel" && model.toLowerCase().includes("scaledown/toolcall"));

  const payload: Record<string, any> = {
    messages: payloadMessages.map((m) => {
      const item: Record<string, any> = {
        role: m.role,
        content: m.content
      };
      if (m.name) item.name = m.name;
      if (m.tool_call_id) item.tool_call_id = m.tool_call_id;
      if (m.tool_calls) item.tool_calls = m.tool_calls;
      if (m.reasoning_content) item.reasoning_content = m.reasoning_content;
      return item;
    }),
    max_tokens: options?.maxTokens ?? 4096,
    ...(options as any),
    model
  };

  for (const k of NON_LLM_PAYLOAD_KEYS) {
    delete payload[k];
  }

  if (wantStream) {
    payload.stream = true;
  }

  if (options?.temperature !== undefined) {
    payload.temperature = options.temperature;
  }

  if (options?.tools && options.tools.length > 0) {
    payload.tools = options.tools;
    if (options.toolChoice) {
      payload.tool_choice = options.toolChoice;
    }
  } else {
    delete payload.tools;
    delete payload.tool_choice;
  }

  if (options?.reasoningEffort) {
    payload.reasoning_effort = options.reasoningEffort;
  }

  const cfAiBinding = provider === "cloudflare"
    ? (options?.aiBinding || (globalThis as any).__LIATE_CF_AI__)
    : undefined;
  if (cfAiBinding && typeof cfAiBinding.run === "function") {
    const bindingInput: Record<string, any> = {
      messages: payload.messages,
      ...(payload.max_tokens !== undefined ? { max_tokens: payload.max_tokens } : {}),
      ...(payload.temperature !== undefined ? { temperature: payload.temperature } : {}),
      ...(payload.tools ? { tools: payload.tools } : {}),
      ...(wantStream ? { stream: true } : {})
    };
    const bindingResult = await cfAiBinding.run(model, bindingInput);
    if (typeof ReadableStream !== "undefined" && bindingResult instanceof ReadableStream) {
      return parseSseStream(
        new Response(bindingResult, { headers: { "content-type": "text/event-stream" } }),
        model,
        options?.onToken,
        options?.onReasoningToken
      );
    }
    return normalizeChatJsonResponse(bindingResult, model, options, provider);
  }

  if (provider === "cloudflare" && url.includes("$CLOUDFLARE_ACCOUNT_ID")) {
    throw new Error(
      "Missing CLOUDFLARE_ACCOUNT_ID for Cloudflare Workers AI REST endpoint (set CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN, or bind c.env.AI inside Cloudflare Workers)."
    );
  }

  let response = await resilientFetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });

  let effectiveStream = wantStream;
  if (!response.ok) {
    let errText = await response.text().catch(() => "");
    let retried = false;
    const errLower = errText.toLowerCase();
    const shouldStripTemp =
      response.status === 400 &&
      payload.temperature !== undefined &&
      (errLower.includes("temperature") ||
        errLower.includes("upstream model rejected") ||
        errLower.includes("not valid"));
    if (shouldStripTemp) {
      delete payload.temperature;
      retried = true;
    } else if (effectiveStream && errLower.includes("streaming is not supported")) {
      effectiveStream = false;
      delete payload.stream;
      delete payload.stream_options;
      retried = true;
    }
    if (retried) {
      response = await resilientFetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload)
      });
      if (!response.ok) {
        errText = await response.text().catch(() => errText);
      }
    }
    if (!response.ok) {
      throw new Error(`LLM Gateway error (${response.status}) [${provider.toUpperCase()}] at ${url}: ${errText}`);
    }
  }

  const contentType = response.headers?.get?.("content-type") || "";
  if (contentType.includes("octet-stream") || contentType.includes("audio")) {
    const arrayBuf = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    return {
      text: `[Audio Stream Received (${buffer.length} bytes)]`,
      audioBase64: buffer.toString("base64"),
      model
    };
  }

  if (response.body && (contentType.includes("text/event-stream") || (effectiveStream && !contentType.includes("application/json")))) {
    return parseSseStream(response, model, options?.onToken, options?.onReasoningToken);
  }

  const rawText = await response.text();
  if (rawText.trimStart().startsWith("data:")) {
    return parseSseText(rawText, model, options?.onToken, options?.onReasoningToken);
  }
  const data: any = JSON.parse(rawText);
  return normalizeChatJsonResponse(data, model, options, provider);
}
