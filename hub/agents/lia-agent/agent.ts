import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { liate, LiateLlmClient } from "@openliate/liate";

const HERE = dirname(fileURLToPath(import.meta.url));
const WINDOWS_MCP_SCRIPT = resolve(HERE, "lia_windows_mcp.py");

/**
 * Lia — Open-Source Skydive Alternative for Windows ("1 Class = 1 AI Agent")
 *
 * Uses verified $0 / Free-Tier models across Cloudflare Workers AI + Vercel AI Gateway:
 *   - default / vision : cloudflare/@cf/google/gemma-4-26b-a4b-it (256k ctx, Vision + Tools)
 *   - fast             : cloudflare/@cf/zai-org/glm-4.7-flash (Reasoning + Tools)
 *   - ocr              : cloudflare/@cf/moondream/moondream3.1-9B-A2B (Screen OCR)
 *   - decider          : vercel/subquadratic/subq-snap-1.3 (213ms $0 Decisions API)
 *   - stt / tts        : vercel/fish-audio/transcribe-2-pro & vercel/fish-audio/s3-pro
 */
export class Lia extends liate {
  llm = {
    default: "cloudflare/@cf/google/gemma-4-26b-a4b-it",
    fast: "cloudflare/@cf/zai-org/glm-4.7-flash",
    vision: "cloudflare/@cf/google/gemma-4-26b-a4b-it",
    ocr: "cloudflare/@cf/moondream/moondream3.1-9B-A2B",
    decider: "vercel/subquadratic/subq-snap-1.3",
    stt: "vercel/fish-audio/transcribe-2-pro",
    tts: "vercel/fish-audio/s3-pro",
  };

  integration = {
    memory: "sessions/lia",
  };

  agent = {
    name: "lia",
    version: "0.1.0",
    intent:
      "You are Lia, a Windows screen and desktop AI agent (open-source Skydive alternative). " +
      "Always inspect_screen first to read the active window, visual summary, and UI Automation clickable (x, y) coordinates. " +
      "Prefer instant_command for simple scroll/tab/zoom actions. Default to safe dry-run or guide mode; never act on passwords or destructive actions without explicit user confirmation.",
    maxSteps: 6,
    skills: [resolve(HERE, "skills.md")],
  };

  tools = {
    lia_windows: {
      command: "python",
      args: [WINDOWS_MCP_SCRIPT],
      tools: ["inspect_screen", "open_app", "instant_command", "desktop_action"],
    },
  };

  environment = {
    CLOUDFLARE_ACCOUNT_ID: "$CLOUDFLARE_ACCOUNT_ID",
    CLOUDFLARE_API_TOKEN: "$CLOUDFLARE_API_TOKEN",
    AI_GATEWAY_API_KEY: "$AI_GATEWAY_API_KEY",
    LIA_MODE: process.env.LIA_MODE || "dry-run",
    LIA_VISION_MODEL: process.env.LIA_VISION_MODEL || "@cf/google/gemma-4-26b-a4b-it",
  };

  /**
   * Optional sub-second safety/approval check via Vercel's $0 Decisions API (`subq-snap-1.3`).
   */
  public async evaluateActionSafety(actionSummary: string) {
    const client = new LiateLlmClient();
    return client.decide(
      actionSummary,
      {
        safety: {
          type: "choice",
          instructions:
            "Classify whether this Windows desktop action is safe to run automatically (allow) or must ask the user first (confirm_first).",
          choices: [
            {
              value: "allow",
              description: "Safe non-destructive read, inspect, scroll, zoom, open Notepad/calculator, or focus change.",
            },
            {
              value: "confirm_first",
              description: "Sending emails/messages, deleting files, purchases/payments, passwords, or closing apps.",
            },
          ],
        },
      },
      { model: this.llm.decider }
    );
  }

  /**
   * Transcribe user speech audio using Vercel's $0 STT model (`fish-audio/transcribe-2-pro`).
   */
  public async transcribeVoice(audio: Buffer | Uint8Array, mediaType = "audio/mpeg") {
    const key = process.env.AI_GATEWAY_API_KEY?.trim();
    if (!key) throw new Error("Missing AI_GATEWAY_API_KEY for Vercel Fish Audio STT.");
    const modelId = this.llm.stt.replace(/^vercel\//, "");
    const res = await fetch("https://ai-gateway.vercel.sh/v4/ai/transcription-model", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "ai-gateway-protocol-version": "0.0.1",
        "ai-model-id": modelId,
      },
      body: JSON.stringify({ audio: Buffer.from(audio).toString("base64"), mediaType }),
    });
    if (!res.ok) throw new Error(`Vercel STT error (${res.status}): ${await res.text()}`);
    const data = (await res.json()) as { text?: string; language?: string; durationInSeconds?: number };
    const cleanText = String(data.text || "").replace(/<\|speaker:\d+\|>\s*/g, "").trim();
    return { transcript: cleanText, language: data.language, durationInSeconds: data.durationInSeconds, model: modelId };
  }

  /**
   * Synthesize spoken response/context using Vercel's $0 TTS model (`fish-audio/s3-pro`).
   */
  public async speakText(text: string) {
    const key = process.env.AI_GATEWAY_API_KEY?.trim();
    if (!key) throw new Error("Missing AI_GATEWAY_API_KEY for Vercel Fish Audio TTS.");
    const modelId = this.llm.tts.replace(/^vercel\//, "");
    const res = await fetch("https://ai-gateway.vercel.sh/v4/ai/speech-model", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "ai-gateway-protocol-version": "0.0.1",
        "ai-model-id": modelId,
      },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) throw new Error(`Vercel TTS error (${res.status}): ${await res.text()}`);
    const data = (await res.json()) as { audio?: string };
    const audioBuffer = Buffer.from(String(data.audio || ""), "base64");
    return { audioBuffer, contentType: "audio/mpeg", byteLength: audioBuffer.length, model: modelId };
  }
}

export default Lia;

if (import.meta.main) {
  const prompt =
    process.argv.slice(2).join(" ").trim() ||
    "Inspect my Windows screen right now and summarize what you see, screen resolution, and top clickable UI controls (dry-run only).";
  const lia = new Lia();
  const res = await lia.run(prompt);
  console.log(res.text);
  await lia.close();
}
