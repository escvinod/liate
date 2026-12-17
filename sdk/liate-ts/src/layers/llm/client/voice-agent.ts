import type { LlmVoiceAgentOptions, LlmVoiceAgentSession } from "@/layers/llm/types";
import { DEEPGRAM_VOICE_AGENT_WS, resolveDeepgramVoiceAgentUrl } from "@/layers/llm/providers/deepgram";
import { type LlmClientConfig, loadHubLlm, resolveKeyAndHeaders, resolveModelOrFetch } from "@/layers/llm/client/shared";

/**
 * Connects to Deepgram Voice Agent API v1 over WebSocket, completes the
 * Welcome -> Settings -> SettingsApplied handshake, and returns a live session.
 */
export async function connectVoiceAgent(
  options: LlmVoiceAgentOptions = {},
  clientApiKey?: string,
  clientOptions?: LlmClientConfig
): Promise<LlmVoiceAgentSession> {
  const provider = (options.provider || clientOptions?.provider || "deepgram").toLowerCase();
  const { key } = resolveKeyAndHeaders(provider, options.apiKey, clientApiKey);
  if (!key) {
    throw new Error(`Missing API key for Voice Agent provider '${provider}'.`);
  }

  const region = options.region ?? clientOptions?.region;
  const hub = loadHubLlm(provider);
  const endpoint =
    options.endpoint ||
    (region ? resolveDeepgramVoiceAgentUrl(region) : hub.voice_agent_endpoint) ||
    DEEPGRAM_VOICE_AGENT_WS;

  let settingsPayload = options.settings;
  if (!settingsPayload) {
    if (!options.thinkProvider || !options.thinkModel) {
      throw new Error(
        "Missing required Voice Agent think configuration: pass thinkProvider and thinkModel (or full settings)."
      );
    }

    const listenModel =
      options.listenModel ||
      (await resolveModelOrFetch(undefined, provider, "stt", key, clientOptions, clientApiKey)).model;
    const speakModel =
      options.speakModel ||
      (await resolveModelOrFetch(undefined, provider, "tts", key, clientOptions, clientApiKey)).model;

    settingsPayload = {
      type: "Settings",
      audio: {
        input: {
          encoding: options.inputEncoding || "linear16",
          sample_rate: options.inputSampleRate ?? 16000
        },
        output: {
          encoding: options.outputEncoding || "linear16",
          sample_rate: options.outputSampleRate ?? 24000,
          container: options.outputContainer || "none"
        }
      },
      agent: {
        listen: {
          provider: {
            type: "deepgram",
            model: listenModel
          }
        },
        think: {
          provider: {
            type: options.thinkProvider,
            model: options.thinkModel
          },
          ...(options.prompt ? { prompt: options.prompt } : {})
        },
        speak: {
          provider: {
            type: "deepgram",
            model: speakModel
          }
        },
        ...(options.greeting ? { greeting: options.greeting } : {})
      }
    };
  }

  const ws = new WebSocket(endpoint, ["token", key]);

  return await new Promise<LlmVoiceAgentSession>((resolve, reject) => {
    let settled = false;
    let requestId: string | undefined;

    const failEarly = (err: Error) => {
      if (!settled) {
        settled = true;
        try { ws.close(); } catch {}
        reject(err);
      }
    };

    ws.onmessage = async (event: MessageEvent) => {
      if (typeof event.data === "string") {
        let msg: any;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg.type === "Welcome" && !settled) {
          requestId = msg.request_id;
          ws.send(JSON.stringify(settingsPayload));
        } else if (msg.type === "SettingsApplied" && !settled) {
          settled = true;
          resolve({
            endpoint,
            requestId,
            rawSocket: ws,
            sendAudio: (audio) => ws.send(audio as any),
            sendMessage: (content) =>
              ws.send(JSON.stringify({ type: "InjectUserMessage", content })),
            sendKeepAlive: () => ws.send(JSON.stringify({ type: "KeepAlive" })),
            close: () => ws.close()
          });
        } else if (msg.type === "Error" && !settled) {
          failEarly(new Error(`Voice Agent error: ${msg.description || msg.message || JSON.stringify(msg)}`));
        }

        options.onEvent?.(msg);
        return;
      }

      if (event.data instanceof ArrayBuffer) {
        options.onAudio?.(new Uint8Array(event.data));
      } else if (ArrayBuffer.isView(event.data)) {
        options.onAudio?.(new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength));
      } else if (typeof Blob !== "undefined" && event.data instanceof Blob) {
        const buf = await event.data.arrayBuffer();
        options.onAudio?.(new Uint8Array(buf));
      }
    };

    ws.onerror = (err) => {
      options.onError?.(err);
      failEarly(new Error(`Voice Agent WebSocket connection failed (${endpoint}).`));
    };

    ws.onclose = (ev) => {
      options.onClose?.(ev);
      if (!settled) {
        failEarly(new Error(`Voice Agent closed before SettingsApplied (code ${ev.code}).`));
      }
    };
  });
}
