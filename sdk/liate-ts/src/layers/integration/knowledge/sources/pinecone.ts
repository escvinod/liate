import type { KnowledgeDoc, VectorKnowledgeConfig } from "@/layers/integration/types";
import { embedTexts, resolveKnowledgeRef } from "@/layers/integration/knowledge/embeddings";
import type { VectorSearchHit } from "@/layers/integration/knowledge/sources/pgvector";

const DEFAULT_PINECONE_API_VERSION = "2026-07";
const DEFAULT_PINECONE_LOCAL_URL = "http://127.0.0.1:5081";

function isLocalHostname(hostOrUrl: string): boolean {
  const withoutScheme = hostOrUrl.replace(/^https?:\/\//i, "").split("/")[0] || "";
  const host = withoutScheme.replace(/:\d+$/, "").toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host === "host.docker.internal" ||
    host.endsWith(".local")
  );
}

/**
 * Resolves a Pinecone data-plane base URL (`https://...` for Pinecone Cloud or
 * `http://...` for Pinecone Local Docker containers / local emulators).
 */
export function resolvePineconeBaseUrl(config: Pick<VectorKnowledgeConfig, "vector" | "indexHost">): {
  baseUrl: string;
  isLocal: boolean;
} {
  const isLocalPreset = config.vector.trim().toLowerCase() === "pinecone-local";
  const rawHost =
    resolveKnowledgeRef(config.indexHost) ||
    process.env.PINECONE_INDEX_HOST?.trim() ||
    (isLocalPreset ? DEFAULT_PINECONE_LOCAL_URL : "");

  if (!rawHost) {
    return { baseUrl: "", isLocal: isLocalPreset };
  }

  const trimmed = rawHost.replace(/\/+$/, "");
  if (/^http:\/\//i.test(trimmed)) {
    return { baseUrl: trimmed, isLocal: true };
  }
  if (/^https:\/\//i.test(trimmed)) {
    return { baseUrl: trimmed, isLocal: isLocalHostname(trimmed) };
  }

  const localHost = isLocalPreset || isLocalHostname(trimmed);
  return {
    baseUrl: `${localHost ? "http" : "https"}://${trimmed}`,
    isLocal: localHost
  };
}

/**
 * Layer [I] Pinecone Vector Knowledge Source (Cloud REST 2026-07 & Pinecone Local).
 * Zero extra npm packages — uses native fetch against Pinecone Cloud or http://localhost:5081.
 */
export class PineconeSource {
  public readonly baseUrl: string;
  public readonly isLocal: boolean;
  private readonly apiKey: string;
  private readonly apiVersion: string;
  private readonly namespace?: string;

  constructor(private config: VectorKnowledgeConfig) {
    const resolved = resolvePineconeBaseUrl(config);
    this.baseUrl = resolved.baseUrl;
    this.isLocal = resolved.isLocal;
    const explicitKey = resolveKnowledgeRef(config.apiKey) || process.env.PINECONE_API_KEY?.trim() || "";
    this.apiKey = explicitKey || (this.isLocal ? "pclocal" : "");
    this.apiVersion = process.env.PINECONE_API_VERSION?.trim() || DEFAULT_PINECONE_API_VERSION;
    this.namespace = config.namespace;
  }

  private assertConfigured() {
    if (!this.baseUrl) {
      throw new Error(
        "[Liate Knowledge Error]: Pinecone requires PINECONE_INDEX_HOST (indexHost) or vector: 'pinecone-local'."
      );
    }
    if (!this.isLocal && !this.apiKey) {
      throw new Error(
        "[Liate Knowledge Error]: Pinecone Cloud requires PINECONE_API_KEY (apiKey). For keyless local dev, use http://localhost:5081 or vector: 'pinecone-local'."
      );
    }
  }

  private async postJson<T = any>(path: string, payload: Record<string, any>): Promise<T> {
    this.assertConfigured();
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Api-Key": this.apiKey,
        "Content-Type": "application/json",
        "X-Pinecone-Api-Version": this.apiVersion
      },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      const err = await res.text().catch(() => "");
      throw new Error(`Pinecone ${path} error (${res.status}): ${err}`);
    }
    return (await res.json()) as T;
  }

  public async upsert(docs: KnowledgeDoc[], precomputedVectors?: number[][]): Promise<number> {
    if (!docs.length) return 0;

    const vectors = precomputedVectors ?? await embedTexts(
      docs.map((d) => d.content),
      this.config.embedModel,
      { apiKey: this.config.embedApiKey, baseUrl: this.config.embedBaseUrl }
    );

    const payload: Record<string, any> = {
      vectors: docs.map((d, i) => ({
        id: d.id,
        values: vectors[i],
        metadata: {
          source: d.source,
          content: d.content,
          ...(d.metadata || {})
        }
      }))
    };
    if (this.namespace) payload.namespace = this.namespace;

    await this.postJson("/vectors/upsert", payload);
    return docs.length;
  }

  public async query(queryText: string, queryVector?: number[]): Promise<VectorSearchHit[]> {
    const vector = queryVector ?? (await embedTexts([queryText], this.config.embedModel, {
      apiKey: this.config.embedApiKey,
      baseUrl: this.config.embedBaseUrl
    }))[0];
    if (!vector) return [];

    const payload: Record<string, any> = {
      vector,
      topK: this.config.topK ?? 5,
      includeMetadata: true
    };
    if (this.namespace) payload.namespace = this.namespace;

    const data = await this.postJson<{ matches?: any[] }>("/query", payload);
    return (data.matches || []).map((m: any) => ({
      id: m.id,
      source: m.metadata?.source || (this.isLocal ? "pinecone-local" : "pinecone"),
      content: m.metadata?.content || "",
      score: Number(m.score ?? 0),
      metadata: m.metadata
    }));
  }
}
