import type { ProviderDefinition } from "@/layers/llm/types";
import { cleanUrl } from "@/layers/llm/providers/openai-compat";

function resolveVercelBaseUrl(): string {
  const raw = (typeof process !== "undefined" && (process.env?.VERCEL_AI_GATEWAY_BASE_URL || process.env?.AI_GATEWAY_BASE_URL))
    ? cleanUrl((process.env.VERCEL_AI_GATEWAY_BASE_URL || process.env.AI_GATEWAY_BASE_URL)!)
    : "https://ai-gateway.vercel.sh/v1";
  return raw.endsWith("/v1") ? raw : `${raw}/v1`;
}

/**
 * Built-in Layer [L] Provider for Vercel AI Gateway (ai-gateway.vercel.sh/v1).
 */
export const vercelProvider: ProviderDefinition = {
  id: "vercel",
  name: "Vercel AI Gateway",
  version: "v1",
  baseUrl: resolveVercelBaseUrl,
  envKeys: ["AI_GATEWAY_API_KEY", "VERCEL_AI_GATEWAY_API_KEY"],
  features: {
    tool_calling: true,
    streaming: true,
    reasoning: true
  }
};
