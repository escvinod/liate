/**
 * Liate — Layer [L]: Large Models & AI Gateway
 *
 * Modular Architecture:
 * - providers/   : 1 file per provider (Sarvam, Neon, Gnani, Deepgram, Ollama, OpenRouter, Groq, custom OpenAI-compat)
 * - transport/   : Shared resilient HTTP + SSE streaming engine
 * - normalize.ts : Zero-hardcode model & MultiModelMap normalization
 * - client.ts    : LiateLlmClient
 * - router.ts    : LLMRouter
 */

export * from "@/layers/llm/types";
export * from "@/layers/llm/normalize";
export * from "@/layers/llm/transport/fetch";
export * from "@/layers/llm/transport/sse";
export * from "@/layers/llm/providers/openai-compat";
export { resolveCloudflareBaseUrl, cloudflareProvider } from "@/layers/llm/providers/cloudflare";
export * from "@/layers/llm/providers/registry";
export {
  DEEPGRAM_LISTEN_WS,
  DEEPGRAM_FLUX_WS,
  DEEPGRAM_VOICE_AGENT_WS,
  DEEPGRAM_INDIA_BASE_URL,
  DEEPGRAM_INDIA_VOICE_AGENT_WS,
  resolveDeepgramHost,
  resolveDeepgramBaseUrl,
  resolveDeepgramVoiceAgentUrl
} from "@/layers/llm/providers/deepgram";
export * from "@/layers/llm/client";
export * from "@/layers/llm/router";
