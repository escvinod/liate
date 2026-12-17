import type { LlmSttOptions, LlmSttResponse, LlmTtsOptions, LlmTtsResponse } from "@/layers/llm/types";
import { resilientFetch } from "@/layers/llm/transport/fetch";
import {
  type LlmClientConfig,
  isDeepgramProvider,
  loadHubLlm,
  resolveAudioEndpoint,
  resolveKeyAndHeaders,
  resolveMipOptOut,
  resolveModelOrFetch,
  withQueryParams
} from "@/layers/llm/client/shared";

export async function executeTts(
  options: LlmTtsOptions,
  clientApiKey?: string,
  clientOptions?: LlmClientConfig
): Promise<LlmTtsResponse> {
  const { provider, model } = await resolveModelOrFetch(
    options.model,
    options.provider,
    "tts",
    options.apiKey,
    clientOptions,
    clientApiKey
  );

  const hub = loadHubLlm(provider);
  const { key, headers } = resolveKeyAndHeaders(provider, options.apiKey, clientApiKey);
  if (!key) {
    throw new Error(`Missing API key for TTS provider '${provider}'.`);
  }

  const isDeepgram = isDeepgramProvider(provider);
  const baseTtsUrl = resolveAudioEndpoint(
    "speak",
    hub.tts_endpoint || hub.endpoint,
    options,
    clientOptions,
    isDeepgram
  );
  const ttsUrl = isDeepgram
    ? withQueryParams(baseTtsUrl, {
        model,
        encoding: options.encoding,
        sample_rate: options.sampleRate,
        container: options.container,
        mip_opt_out: resolveMipOptOut(options.mipOptOut, clientOptions?.mipOptOut)
      })
    : baseTtsUrl;

  const res = await resilientFetch(ttsUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(
      isDeepgram
        ? { text: options.text }
        : { ...options, text: options.text, model }
    )
  });

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`TTS error (${res.status}) [${provider.toUpperCase()}]: ${err}`);
  }

  const arrayBuffer = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  return {
    audioBuffer: buffer,
    contentType: res.headers?.get?.("content-type") || "application/octet-stream",
    model,
    voice: options.voice || (isDeepgram ? model : "default"),
    byteLength: buffer.length
  };
}

export async function executeStt(
  options: LlmSttOptions,
  clientApiKey?: string,
  clientOptions?: LlmClientConfig
): Promise<LlmSttResponse> {
  if (!options.audio && !options.url) {
    throw new Error("STT requires either 'audio' (Buffer/Uint8Array) or 'url'.");
  }

  const { provider, model } = await resolveModelOrFetch(
    options.model,
    options.provider,
    "stt",
    options.apiKey,
    clientOptions,
    clientApiKey
  );

  const hub = loadHubLlm(provider);
  const baseSttUrl = resolveAudioEndpoint(
    "listen",
    hub.stt_endpoint || hub.endpoint,
    options,
    clientOptions,
    isDeepgramProvider(provider)
  );

  const { key, headers } = resolveKeyAndHeaders(provider, options.apiKey, clientApiKey);
  if (!key) {
    throw new Error(`Missing API key for STT provider '${provider}'.`);
  }

  const sttUrl = withQueryParams(baseSttUrl, {
    model,
    language: options.language,
    smart_format: options.smartFormat,
    diarize: options.diarize,
    punctuate: options.punctuate,
    detect_language: options.detectLanguage,
    encoding: options.encoding,
    sample_rate: options.sampleRate,
    mip_opt_out: resolveMipOptOut(options.mipOptOut, clientOptions?.mipOptOut)
  });

  const reqHeaders: Record<string, string> = { ...headers };
  let body: BodyInit;
  if (options.audio) {
    reqHeaders["Content-Type"] = options.contentType || "application/octet-stream";
    body = options.audio as unknown as BodyInit;
  } else {
    reqHeaders["Content-Type"] = "application/json";
    body = JSON.stringify({ url: options.url });
  }

  const res = await resilientFetch(sttUrl, {
    method: "POST",
    headers: reqHeaders,
    body
  });

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`STT error (${res.status}) [${provider.toUpperCase()}]: ${err}`);
  }

  const data: any = await res.json();
  const channel = data?.results?.channels?.[0];
  const alt = channel?.alternatives?.[0];

  return {
    transcript: alt?.transcript ?? data?.text ?? "",
    confidence: alt?.confidence,
    words: alt?.words,
    metadata: data?.metadata,
    model,
    detectedLanguage: channel?.detected_language
  };
}
