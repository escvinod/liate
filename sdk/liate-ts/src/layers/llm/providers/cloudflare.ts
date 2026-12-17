import type { ProviderDefinition } from "@/layers/llm/types";
import { cleanUrl } from "@/layers/llm/providers/openai-compat";

/**
 * Resolves the Cloudflare Workers AI or AI Gateway OpenAI-compatible base URL.
 * Prefers explicit CLOUDFLARE_BASE_URL, then AI Gateway compat when
 * CLOUDFLARE_AI_GATEWAY_ID + CLOUDFLARE_ACCOUNT_ID are set, then direct Workers AI v1.
 */
export function resolveCloudflareBaseUrl(envSource?: Record<string, string | undefined>): string {
  const source = envSource ?? (typeof process !== "undefined" ? process.env : undefined);
  const explicit = source?.CLOUDFLARE_BASE_URL;
  if (explicit) {
    return cleanUrl(explicit);
  }

  const accountId = source?.CLOUDFLARE_ACCOUNT_ID?.trim();
  const gatewayId = source?.CLOUDFLARE_AI_GATEWAY_ID?.trim();

  if (accountId && gatewayId) {
    return `https://gateway.ai.cloudflare.com/v1/${accountId}/${gatewayId}/compat`;
  }
  if (accountId) {
    return `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`;
  }
  return "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/ai/v1";
}

export const cloudflareProvider: ProviderDefinition = {
  id: "cloudflare",
  name: "Cloudflare Workers AI",
  version: "v1",
  baseUrl: () => resolveCloudflareBaseUrl(),
  envKeys: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_KEY", "CF_AIG_TOKEN"],
  modelPrefixes: ["@cf/", "@hf/"],
  defaultHeaders: () => ({
    Authorization: "Bearer $CLOUDFLARE_API_TOKEN",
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
