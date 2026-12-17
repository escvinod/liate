import type { ProviderDefinition } from "@/layers/llm/types";
import { cleanUrl } from "@/layers/llm/providers/openai-compat";

function resolveOpenAiBaseUrl(): string {
  const raw = (typeof process !== "undefined" && process.env?.OPENAI_BASE_URL)
    ? cleanUrl(process.env.OPENAI_BASE_URL)
    : "https://api.openai.com/v1";
  return raw.endsWith("/v1") ? raw : `${raw}/v1`;
}

export const openaiProvider: ProviderDefinition = {
  id: "openai",
  name: "OpenAI",
  version: "v1",
  baseUrl: resolveOpenAiBaseUrl,
  envKeys: ["OPENAI_API_KEY"],
  modelPrefixes: ["o1", "o3", "o4"],
  defaultHeaders: () => ({
    Authorization: "Bearer $OPENAI_API_KEY",
    "Content-Type": "application/json"
  }),
  authHeaders: (key): Record<string, string> => {
    if (!key) return {};
    return {
      Authorization: `Bearer ${key}`
    };
  },
  features: {
    tool_calling: true,
    streaming: true,
    reasoning: true
  }
};
