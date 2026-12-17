import type { DiscoveredModel } from "@/layers/llm/types";
import { resilientFetch } from "@/layers/llm/transport/fetch";
import { HubResolver, getProvider } from "@/layers/llm/providers/registry";
import { resolveProviderApiKey } from "@/layers/llm/providers/openai-compat";

/**
 * Dynamically fetch live models list from a registered provider's models endpoint.
 * Zero hardcoded model lists.
 */
export async function fetchProviderModels(
  provider: string,
  apiKey?: string,
  customUrl?: string
): Promise<DiscoveredModel[]> {
  const providerId = provider.toLowerCase();
  const hub = HubResolver.loadLLM(providerId);
  const modelsUrl = customUrl || hub.models_endpoint;
  if (!modelsUrl) {
    return [];
  }

  const providerDef = getProvider(providerId);
  const key = resolveProviderApiKey(providerDef ?? providerId, apiKey);
  const headers: Record<string, string> = {};
  if (key) {
    if (providerDef?.authHeaders) {
      Object.assign(headers, providerDef.authHeaders(key));
    } else {
      headers["Authorization"] = `Bearer ${key}`;
    }
  }

  const res = await resilientFetch(modelsUrl, {
    headers,
    signal: AbortSignal.timeout(5000)
  });
  if (res.status === 404) {
    return [];
  }
  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new Error(`Models endpoint error (${res.status}) [${providerId.toUpperCase()}] at ${modelsUrl}: ${errBody}`);
  }

  const data: any = await res.json();
  const rawEntries: Array<{ item: any; kind?: "chat" | "stt" | "tts" }> = Array.isArray(data)
    ? data.map((item) => ({ item, kind: "chat" }))
    : Array.isArray(data.data)
      ? data.data.map((item: any) => ({ item, kind: "chat" }))
      : Array.isArray(data.models)
        ? data.models.map((item: any) => ({ item, kind: "chat" }))
        : [
            ...(Array.isArray(data.stt) ? data.stt.map((item: any) => ({ item, kind: "stt" as const })) : []),
            ...(Array.isArray(data.tts) ? data.tts.map((item: any) => ({ item, kind: "tts" as const })) : [])
          ];

  return rawEntries
    .map(({ item, kind }) => {
      const id = typeof item === "string"
        ? item
        : (item.canonical_name || item.id || item.name || "");
      return {
        id: id.startsWith(`${providerId}/`) ? id : `${providerId}/${id}`,
        kind: item.kind || kind,
        object: item.object || "model",
        created: item.created || Math.floor(Date.now() / 1000),
        owned_by: item.owned_by || providerId,
        provider: providerId,
        description: item.description
          || (item.canonical_name && item.name
            ? `${item.name} (${item.architecture || providerId})`
            : `${providerId.toUpperCase()} Model (${id})`)
      };
    })
    .filter((m: DiscoveredModel) => Boolean(m.id) && m.id !== `${providerId}/`);
}
