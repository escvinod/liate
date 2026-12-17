import type { HubLLMDefinition, ProviderDefinition } from "@/layers/llm/types";
import {
  toHubLLMDefinition,
  createOpenAICompatDefinition
} from "@/layers/llm/providers/openai-compat";
import { sarvamProvider } from "@/layers/llm/providers/sarvam";
import { neonProvider } from "@/layers/llm/providers/neon";
import { cloudflareProvider } from "@/layers/llm/providers/cloudflare";
import { vercelProvider } from "@/layers/llm/providers/vercel";
import { gnaniProvider } from "@/layers/llm/providers/gnani";
import { ollamaProvider } from "@/layers/llm/providers/ollama";
import { openrouterProvider } from "@/layers/llm/providers/openrouter";
import { groqProvider } from "@/layers/llm/providers/groq";
import { openaiProvider } from "@/layers/llm/providers/openai";
import {
  deepgramProvider,
  deepgramIndiaProvider,
  deepgramEuProvider
} from "@/layers/llm/providers/deepgram";

/**
 * Built-in Layer [L] Providers.
 * To add a new provider in a PR: create 1 file under providers/ and add it here.
 */
export const BUILTIN_PROVIDERS: ProviderDefinition[] = [
  sarvamProvider,
  neonProvider,
  cloudflareProvider,
  vercelProvider,
  gnaniProvider,
  ollamaProvider,
  openrouterProvider,
  groqProvider,
  openaiProvider,
  deepgramProvider
];

const PROVIDER_MAP = new Map<string, ProviderDefinition>(
  [...BUILTIN_PROVIDERS, deepgramIndiaProvider, deepgramEuProvider].map((p) => [
    p.id.toLowerCase(),
    p
  ])
);

export function getProvider(providerName: string): ProviderDefinition | undefined {
  return PROVIDER_MAP.get(providerName.toLowerCase());
}

export function listProviders(): ProviderDefinition[] {
  return [...BUILTIN_PROVIDERS];
}

/**
 * Detects a provider slug from an unprefixed model name using registered modelPrefixes.
 * Throws if no registered prefix matches so unprefixed models never silently route to the wrong provider.
 */
export function detectProviderFromModel(modelName: string): string {
  const lower = modelName.toLowerCase();
  for (const p of BUILTIN_PROVIDERS) {
    if (p.modelPrefixes?.some((prefix) => lower.startsWith(prefix))) {
      return p.id;
    }
  }
  const registered = BUILTIN_PROVIDERS.map((p) => p.id).join(", ");
  throw new Error(
    `[Liate Error]: Cannot infer provider for model '${modelName}'. Declare '<provider>/<model>' explicitly (registered: ${registered}).`
  );
}

/**
 * Hub Resolver: Gateways for built-in providers and explicitly configured OpenAI-compatible gateways.
 */
export class HubResolver {
  public static getBuiltinGateways(): Record<string, HubLLMDefinition> {
    const gateways: Record<string, HubLLMDefinition> = {};
    for (const p of BUILTIN_PROVIDERS) {
      gateways[p.id] = toHubLLMDefinition(p);
    }
    return gateways;
  }

  public static loadLLM(providerName: string): HubLLMDefinition {
    const provider = getProvider(providerName);
    if (provider) {
      return toHubLLMDefinition(provider);
    }
    const upper = providerName.replace(/[^a-z0-9]/gi, "_").toUpperCase();
    const envBaseUrl = typeof process !== "undefined" ? process.env[`${upper}_BASE_URL`]?.trim() : undefined;
    if (envBaseUrl) {
      return createOpenAICompatDefinition(providerName, envBaseUrl);
    }
    const registered = Array.from(PROVIDER_MAP.keys()).join(", ");
    throw new Error(
      `[Liate Error]: Unknown LLM provider '${providerName}'. Use a registered provider (${registered}) or pass explicit baseUrl/endpoint (or set ${upper}_BASE_URL).`
    );
  }
}
