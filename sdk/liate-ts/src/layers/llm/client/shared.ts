import { extractModelName, normalizeModelConfig } from "@/layers/llm/normalize";
import { HubResolver, getProvider } from "@/layers/llm/providers/registry";
import { resolveProviderApiKey, buildProviderHeaders } from "@/layers/llm/providers/openai-compat";
import { resolveDeepgramBaseUrl } from "@/layers/llm/providers/deepgram";
import { fetchProviderModels } from "@/layers/llm/client/models";

export interface LlmClientConfig {
  endpoint?: string;
  baseUrl?: string;
  provider?: string;
  region?: string;
  mipOptOut?: boolean;
}

export function isDeepgramProvider(provider: string): boolean {
  return provider === "deepgram" || provider.startsWith("deepgram-");
}

export function resolveMipOptOut(opt?: boolean, clientOpt?: boolean): boolean | undefined {
  if (opt !== undefined) return opt;
  if (clientOpt !== undefined) return clientOpt;
  if (process.env.DEEPGRAM_MIP_OPT_OUT === "true") return true;
  return undefined;
}

export function resolveAudioEndpoint(
  op: "listen" | "speak",
  fallback: string,
  options?: { endpoint?: string; baseUrl?: string; region?: string },
  clientOptions?: { endpoint?: string; baseUrl?: string; region?: string },
  isDeepgram?: boolean
): string {
  const endpoint = options?.endpoint || clientOptions?.endpoint;
  if (endpoint) return endpoint;
  const baseUrl = options?.baseUrl || clientOptions?.baseUrl;
  if (baseUrl) return `${baseUrl.replace(/\/+$/, "")}/${op}`;
  const region = options?.region || clientOptions?.region;
  if (isDeepgram && region) {
    return `${resolveDeepgramBaseUrl(region)}/${op}`;
  }
  return fallback;
}

export function withQueryParams(
  rawUrl: string,
  params: Record<string, string | number | boolean | undefined>
): string {
  const url = new URL(rawUrl);
  for (const [key, val] of Object.entries(params)) {
    if (val !== undefined && val !== null && val !== "") {
      url.searchParams.set(key, String(val));
    }
  }
  return url.toString();
}

export function resolveKeyAndHeaders(
  provider: string,
  explicitKey?: string,
  clientKey?: string
): { key?: string; headers: Record<string, string> } {
  const providerDef = getProvider(provider);
  const key = resolveProviderApiKey(providerDef ?? provider, explicitKey ?? clientKey);
  const headers = providerDef
    ? buildProviderHeaders(providerDef, key)
    : {
        "Content-Type": "application/json",
        ...(key ? { Authorization: `Bearer ${key}` } : {})
      };
  return { key, headers };
}

export async function resolveModelOrFetch(
  explicitModel: string | undefined,
  providerHint: string | undefined,
  kind: "chat" | "stt" | "tts",
  apiKey?: string,
  clientOptions?: LlmClientConfig,
  clientApiKey?: string
): Promise<{ provider: string; model: string }> {
  if (explicitModel) {
    const normalized = normalizeModelConfig(explicitModel);
    return {
      provider: (providerHint || normalized.provider).toLowerCase(),
      model: normalized.model
    };
  }

  const provider = (providerHint || clientOptions?.provider)?.toLowerCase();
  if (!provider) {
    throw new Error("Missing required Layer [L] model definition. Specify a model or provider for live discovery.");
  }

  const discovered = await fetchProviderModels(provider, apiKey ?? clientApiKey);
  const matched = discovered.find((m) => m.kind === kind) || discovered[0];
  if (!matched) {
    throw new Error(`No live ${kind.toUpperCase()} models discovered from provider '${provider}'. Specify a model explicitly.`);
  }

  return {
    provider,
    model: extractModelName(matched.id)
  };
}

export function loadHubLlm(provider: string) {
  return HubResolver.loadLLM(provider);
}
