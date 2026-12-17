import type {
  DiscoveredModel,
  LlmChatOptions,
  LlmChatResponse,
  LlmMessage,
  LlmSttOptions,
  LlmSttResponse,
  LlmTtsOptions,
  LlmTtsResponse,
  LlmVoiceAgentOptions,
  LlmVoiceAgentSession
} from "@/layers/llm/types";
import type { LlmClientConfig } from "@/layers/llm/client/shared";
import { parseSseStream } from "@/layers/llm/transport/sse";
import { executeChat, executeDecision } from "@/layers/llm/client/chat";
import { executeStt, executeTts } from "@/layers/llm/client/audio";
import { connectVoiceAgent } from "@/layers/llm/client/voice-agent";
import { fetchProviderModels } from "@/layers/llm/client/models";

/**
 * Liate LLM Client
 * Facade routing to modular Layer [L] subcomponents (`chat`, `audio`, `voice-agent`, `models`).
 * Zero hardcoded models.
 */
export class LiateLlmClient {
  constructor(
    private apiKey?: string,
    private options?: LlmClientConfig
  ) {}

  public async chat(messages: LlmMessage[], options?: LlmChatOptions): Promise<LlmChatResponse> {
    return executeChat(messages, options, this.apiKey, this.options);
  }

  private async parseSseStream(
    response: Response,
    fallbackModel: string,
    onToken?: (chunk: string) => void,
    onReasoningToken?: (chunk: string) => void
  ): Promise<LlmChatResponse> {
    return parseSseStream(response, fallbackModel, onToken, onReasoningToken);
  }

  public async tts(options: LlmTtsOptions): Promise<LlmTtsResponse> {
    return executeTts(options, this.apiKey, this.options);
  }

  public async stt(options: LlmSttOptions): Promise<LlmSttResponse> {
    return executeStt(options, this.apiKey, this.options);
  }

  public async voiceAgent(options: LlmVoiceAgentOptions = {}): Promise<LlmVoiceAgentSession> {
    return connectVoiceAgent(options, this.apiKey, this.options);
  }

  public async decide(
    state: Record<string, any> | string,
    questions: Record<string, any>,
    options?: { model?: string; apiKey?: string; provider?: string }
  ): Promise<any> {
    return executeDecision(state, questions, options, this.apiKey);
  }

  public static async fetchModels(
    provider: string,
    apiKey?: string,
    customUrl?: string
  ): Promise<DiscoveredModel[]> {
    return fetchProviderModels(provider, apiKey, customUrl);
  }
}

// Liate LLM Client Aliases
export const LiateLlm = LiateLlmClient;
export const SarvamClient = LiateLlmClient;
export const NeonClient = LiateLlmClient;
export const VercelClient = LiateLlmClient;
export const GnaniClient = LiateLlmClient;
export const DeepgramClient = LiateLlmClient;
export const OpenAiClient = LiateLlmClient;
