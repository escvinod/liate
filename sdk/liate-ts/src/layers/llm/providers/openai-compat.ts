import type { HubLLMDefinition, ProviderDefinition } from "@/layers/llm/types";

/**
 * Strips surrounding quotes and trailing slashes from an env URL string.
 */
export function cleanUrl(raw: string): string {
  return raw.trim().replace(/^["']|["']$/g, "").replace(/\/+$/, "");
}

/**
 * Resolves an API key from explicit override or the provider's ordered envKeys list.
 */
export function resolveProviderApiKey(
  provider: ProviderDefinition | string,
  explicitKey?: string,
  envMap?: Record<string, string | undefined>
): string | undefined {
  let key = explicitKey;
  const source = envMap ?? (typeof process !== "undefined" ? process.env : undefined);

  if (!key && source) {
    if (typeof provider === "string") {
      const upper = provider.replace(/[^a-z0-9]/gi, "_").toUpperCase();
      key = source[`${upper}_API_KEY`];
    } else {
      for (const envVar of provider.envKeys) {
        if (source[envVar]) {
          key = source[envVar];
          break;
        }
      }
    }
  }

  return key ? key.trim().replace(/^["']|["']$/g, "") : undefined;
}

/**
 * Builds HTTP headers for a provider request given an optional resolved API key.
 */
export function buildProviderHeaders(
  provider: ProviderDefinition,
  apiKey?: string
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json"
  };

  if (provider.authHeaders) {
    Object.assign(headers, provider.authHeaders(apiKey));
  } else if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  return headers;
}

/**
 * Converts a declarative ProviderDefinition into a HubLLMDefinition for inspection/CLI.
 */
export function toHubLLMDefinition(provider: ProviderDefinition): HubLLMDefinition {
  const baseUrl = cleanUrl(provider.baseUrl());
  const endpoint = provider.endpoint ? provider.endpoint() : `${baseUrl}/chat/completions`;
  const modelsEndpoint = provider.modelsEndpoint ? provider.modelsEndpoint() : `${baseUrl}/models`;
  const primaryEnv = provider.envKeys[0];

  const headers: Record<string, string> = provider.defaultHeaders
    ? provider.defaultHeaders()
    : {
        ...(primaryEnv ? { Authorization: `Bearer $${primaryEnv}` } : {}),
        "Content-Type": "application/json"
      };

  const def: HubLLMDefinition = {
    name: provider.id,
    provider: provider.id,
    version: provider.version,
    base_url: baseUrl,
    endpoint,
    models_endpoint: modelsEndpoint,
    headers,
    features: provider.features
  };

  if (provider.ttsEndpoint) def.tts_endpoint = provider.ttsEndpoint();
  if (provider.sttEndpoint) def.stt_endpoint = provider.sttEndpoint();
  if (provider.systemOneEndpoint) def.systemone_endpoint = provider.systemOneEndpoint();
  if (provider.voiceAgentEndpoint) def.voice_agent_endpoint = provider.voiceAgentEndpoint();

  return def;
}

/**
 * Builds an explicit OpenAI-compatible HubLLMDefinition for a custom baseUrl.
 */
export function createOpenAICompatDefinition(providerName: string, baseUrl: string): HubLLMDefinition {
  const clean = cleanUrl(baseUrl);
  const v1 = clean.endsWith("/v1") ? clean : `${clean}/v1`;
  return {
    name: providerName,
    provider: providerName,
    version: "v1",
    base_url: v1,
    endpoint: `${v1}/chat/completions`,
    models_endpoint: `${v1}/models`,
    headers: {
      Authorization: `Bearer $${providerName.replace(/[^a-z0-9]/gi, "_").toUpperCase()}_API_KEY`,
      "Content-Type": "application/json"
    },
    features: {
      tool_calling: true,
      streaming: true,
      reasoning: true
    }
  };
}
