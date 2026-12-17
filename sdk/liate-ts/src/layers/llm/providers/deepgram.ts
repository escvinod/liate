import { ProviderDefinition } from "@/layers/llm/types";

export const DEEPGRAM_LISTEN_WS = "wss://api.deepgram.com/v1/listen";
export const DEEPGRAM_FLUX_WS = "wss://api.deepgram.com/v2/listen";
export const DEEPGRAM_VOICE_AGENT_WS = "wss://agent.deepgram.com/v1/agent/converse";
export const DEEPGRAM_INDIA_BASE_URL = "https://api.in.deepgram.com/v1";
export const DEEPGRAM_INDIA_VOICE_AGENT_WS = "wss://api.in.deepgram.com/v1/agent/converse";

export type DeepgramRegion = "global" | "in" | "india" | "eu" | "us" | (string & {});

const REGION_HOSTS: Record<string, string> = {
  global: "api.deepgram.com",
  in: "api.in.deepgram.com",
  india: "api.in.deepgram.com",
  eu: "api.eu.deepgram.com",
  us: "api.us.deepgram.com"
};

/**
 * Resolves the regional Deepgram API host (e.g. `api.in.deepgram.com` for India data residency).
 */
export function resolveDeepgramHost(region?: DeepgramRegion): string {
  const key = (region || process.env.DEEPGRAM_REGION || "global").trim().toLowerCase();
  if (!key || key === "global") return "api.deepgram.com";
  if (REGION_HOSTS[key]) return REGION_HOSTS[key];
  return key.includes(".")
    ? key.replace(/^https?:\/\//, "").replace(/\/+$/, "")
    : `api.${key}.deepgram.com`;
}

/**
 * Resolves the Deepgram REST v1 base URL for the given region (defaults to `DEEPGRAM_BASE_URL` or `DEEPGRAM_REGION`).
 */
export function resolveDeepgramBaseUrl(region?: DeepgramRegion): string {
  if (!region && process.env.DEEPGRAM_BASE_URL) {
    return process.env.DEEPGRAM_BASE_URL.replace(/\/+$/, "");
  }
  return `https://${resolveDeepgramHost(region)}/v1`;
}

/**
 * Resolves the Deepgram Voice Agent v1 WebSocket endpoint for the given region.
 */
export function resolveDeepgramVoiceAgentUrl(region?: DeepgramRegion): string {
  if (!region && process.env.DEEPGRAM_AGENT_WS_URL) {
    return process.env.DEEPGRAM_AGENT_WS_URL;
  }
  const host = resolveDeepgramHost(region);
  return host === "api.deepgram.com"
    ? DEEPGRAM_VOICE_AGENT_WS
    : `wss://${host}/v1/agent/converse`;
}

export function createDeepgramProvider(options?: {
  id?: string;
  name?: string;
  region?: DeepgramRegion;
  includeModelPrefixes?: boolean;
}): ProviderDefinition {
  const region = options?.region;
  return {
    id: options?.id || "deepgram",
    name: options?.name || "Deepgram AI",
    version: "1.0",
    baseUrl: () => resolveDeepgramBaseUrl(region),
    endpoint: () => `${resolveDeepgramBaseUrl(region)}/listen`,
    sttEndpoint: () => `${resolveDeepgramBaseUrl(region)}/listen`,
    ttsEndpoint: () => `${resolveDeepgramBaseUrl(region)}/speak`,
    modelsEndpoint: () => `${resolveDeepgramBaseUrl(region)}/models`,
    voiceAgentEndpoint: () => resolveDeepgramVoiceAgentUrl(region),
    envKeys: ["DEEPGRAM_API_KEY"],
    ...(options?.includeModelPrefixes === false ? {} : { modelPrefixes: ["nova-", "flux-", "aura-"] }),
    defaultHeaders: () => ({
      "Content-Type": "application/json"
    }),
    authHeaders: (apiKey?: string): Record<string, string> => ({
      ...(apiKey ? { "Authorization": `Token ${apiKey}` } : {})
    }),
    features: {
      tool_calling: true,
      streaming: true,
      reasoning: false
    }
  };
}

export const deepgramProvider: ProviderDefinition = createDeepgramProvider();

export const deepgramIndiaProvider: ProviderDefinition = createDeepgramProvider({
  id: "deepgram-in",
  name: "Deepgram AI (India Residency)",
  region: "in",
  includeModelPrefixes: false
});

export const deepgramEuProvider: ProviderDefinition = createDeepgramProvider({
  id: "deepgram-eu",
  name: "Deepgram AI (EU Residency)",
  region: "eu",
  includeModelPrefixes: false
});
