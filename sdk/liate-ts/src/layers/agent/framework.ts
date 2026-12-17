import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { extname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { FrameworkConfig, FrameworkExecutionContext, FrameworkOutput, FrameworkSpec } from "@/core/spec";
import type { SandboxConfig } from "@/layers/environment/types";
import type { AgentStep } from "@/layers/agent/types";
import { assertSandboxNetworkAllowed, assertSandboxPathAllowed } from "@/layers/environment/sandbox/guard";

export type { FrameworkConfig, FrameworkExecutionContext, FrameworkOutput, FrameworkSpec };

export type FrameworkType =
  | "auto"
  | "mastra"
  | "ai-sdk"
  | "vercel-ai"
  | "langchain"
  | "langgraph"
  | "crewai"
  | "pydantic-ai"
  | "autogen"
  | "python"
  | "http"
  | "command"
  | "custom";

export type CustomFrameworkHandler = (
  input: string,
  config: FrameworkConfig,
  ctx: FrameworkExecutionContext
) => Promise<FrameworkOutput | string>;

const KNOWN_PREFIXES = new Set([
  "auto",
  "mastra",
  "ai-sdk",
  "vercel-ai",
  "langchain",
  "langgraph",
  "crewai",
  "pydantic-ai",
  "autogen",
  "python",
  "http",
  "command",
  "custom"
]);

const DEFAULT_PYTHON_SYMBOLS = ["agent", "crew", "team", "app", "graph", "run_agent", "run"];

const PYTHON_BRIDGE_SCRIPT = `
import asyncio, importlib, importlib.util, inspect, json, os, sys

def extract_text(val):
    if val is None:
        return ""
    if isinstance(val, str):
        return val
    for attr in ("output", "data", "text", "raw", "content"):
        if hasattr(val, attr):
            inner = getattr(val, attr)
            if inner is not None and not callable(inner):
                return inner if isinstance(inner, str) else json.dumps(inner, default=str)
    if isinstance(val, dict):
        if "messages" in val and isinstance(val["messages"], list) and val["messages"]:
            last = val["messages"][-1]
            if isinstance(last, dict):
                return str(last.get("content", ""))
            return str(getattr(last, "content", last))
        for k in ("output", "text", "response", "result", "content"):
            if k in val and val[k] is not None:
                return val[k] if isinstance(val[k], str) else json.dumps(val[k], default=str)
    msgs = getattr(val, "messages", None)
    if isinstance(msgs, list) and msgs:
        last = msgs[-1]
        if isinstance(last, dict):
            return str(last.get("content", ""))
        return str(getattr(last, "content", last))
    return json.dumps(val, default=str) if isinstance(val, (dict, list)) else str(val)

async def call_maybe_async(fn, *args, **kwargs):
    res = fn(*args, **kwargs)
    if inspect.isawaitable(res):
        return await res
    return res

async def dispatch_obj(obj, fw, user_input):
    if hasattr(obj, "kickoff"):
        try:
            return await call_maybe_async(obj.kickoff, inputs={"input": user_input, "prompt": user_input, "topic": user_input})
        except TypeError:
            return await call_maybe_async(obj.kickoff)
    if fw == "pydantic-ai" and hasattr(obj, "run_sync"):
        return obj.run_sync(user_input)
    if hasattr(obj, "invoke"):
        try:
            return await call_maybe_async(obj.invoke, {"messages": [("user", user_input)], "input": user_input})
        except Exception:
            return await call_maybe_async(obj.invoke, {"input": user_input})
    if hasattr(obj, "run"):
        try:
            return await call_maybe_async(obj.run, task=user_input) if fw == "autogen" else await call_maybe_async(obj.run, user_input)
        except TypeError:
            return await call_maybe_async(obj.run, user_input)
    if callable(obj):
        sig = inspect.signature(obj)
        if len(sig.parameters) == 0:
            inst = obj()
            if any(hasattr(inst, m) for m in ("kickoff", "run_sync", "invoke", "run")):
                return await dispatch_obj(inst, fw, user_input)
            return inst
        return await call_maybe_async(obj, user_input)
    raise RuntimeError(f"Unsupported Python agent object for framework '{fw}'")

async def main():
    payload = json.loads(sys.stdin.read() or "{}")
    target = payload.get("target")
    symbol = payload.get("symbol")
    fw = (payload.get("type") or "python").lower()
    user_input = payload.get("input", "")
    cwd = payload.get("cwd") or os.getcwd()
    if cwd not in sys.path:
        sys.path.insert(0, cwd)

    if os.path.isfile(target):
        spec = importlib.util.spec_from_file_location("liate_ext_agent", os.path.abspath(target))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
    else:
        mod = importlib.import_module(target)

    obj = getattr(mod, symbol, None) if symbol else None
    if obj is None:
        for cand in ${JSON.stringify(DEFAULT_PYTHON_SYMBOLS)}:
            if hasattr(mod, cand):
                obj = getattr(mod, cand)
                break
    if obj is None:
        raise RuntimeError(f"Could not find target agent symbol in '{target}'")

    res = await dispatch_obj(obj, fw, user_input)
    print(json.dumps({"text": extract_text(res)}))

asyncio.run(main())
`;

function interpolateEnvVars(value: string, env: Record<string, string>): string {
  return value.replace(/\$([A-Z0-9_]+)/gi, (_, key: string) => env[key] ?? process.env[key] ?? "");
}

function isLiveAgentInstance(val: any): boolean {
  if (!val || typeof val !== "object") return false;
  const hasConfigTarget = "module" in val || "file" in val || "url" in val || "command" in val;
  if (hasConfigTarget) return false;
  return (
    typeof val.generate === "function" ||
    typeof val.invoke === "function" ||
    typeof val.run === "function" ||
    typeof val.stream === "function"
  );
}

/**
 * Normalizes any declarative framework shorthand or OOP instance into a canonical `FrameworkConfig`.
 */
export function normalizeFrameworkConfig(spec: FrameworkSpec): FrameworkConfig {
  if (typeof spec === "function") {
    return { type: "custom", execute: spec };
  }

  if (typeof spec === "string") {
    const trimmed = spec.trim();
    if (/^https?:\/\//i.test(trimmed)) {
      return { type: "http", url: trimmed };
    }
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx > 1) {
      const prefix = trimmed.slice(0, colonIdx).toLowerCase();
      const rest = trimmed.slice(colonIdx + 1);
      if (KNOWN_PREFIXES.has(prefix)) {
        if (prefix === "http") return { type: "http", url: rest };
        const [modPart, exportName] = rest.split("#", 2);
        const isPy = ["crewai", "pydantic-ai", "autogen", "python"].includes(prefix) || extname(modPart).toLowerCase() === ".py";
        return {
          type: prefix,
          ...(isPy ? { file: modPart } : { module: modPart }),
          ...(exportName ? { export: exportName } : {})
        };
      }
    }
    const [modPart, exportName] = trimmed.split("#", 2);
    const isPy = extname(modPart).toLowerCase() === ".py";
    return {
      type: isPy ? "python" : "auto",
      ...(isPy ? { file: modPart } : { module: modPart }),
      ...(exportName ? { export: exportName } : {})
    };
  }

  if (spec && typeof spec === "object") {
    if (isLiveAgentInstance(spec)) {
      return { type: "auto", instance: spec };
    }
    return { ...spec };
  }

  throw new Error("[Liate Framework Error]: Invalid Layer [A].framework specification.");
}

function resolveLoadedTarget(mod: any, preferredName?: string): any {
  if (!mod || typeof mod !== "object") return mod;
  if (preferredName) {
    if (preferredName in mod) return mod[preferredName];
    throw new Error(`[Liate Framework Error]: Export '${preferredName}' not found in module.`);
  }
  if (mod.default !== undefined && isLiveAgentInstance(mod.default)) return mod.default;
  if (typeof mod.default === "function") return mod.default;
  for (const key of ["agent", "app", "graph", "crew", "run"]) {
    if (key in mod && mod[key] !== undefined) return mod[key];
  }
  for (const val of Object.values(mod)) {
    if (isLiveAgentInstance(val)) return val;
  }
  return mod.default ?? mod;
}

function extractTextFromResult(raw: any): string {
  if (raw == null) return "";
  if (typeof raw === "string") return raw;
  if (typeof raw.text === "string") return raw.text;
  if (typeof raw.output === "string") return raw.output;
  if (typeof raw.content === "string") return raw.content;
  if (Array.isArray(raw.content)) {
    return raw.content
      .map((part: any) => (typeof part === "string" ? part : part?.text ?? ""))
      .join("");
  }
  if (Array.isArray(raw.messages) && raw.messages.length > 0) {
    const last = raw.messages[raw.messages.length - 1];
    return extractTextFromResult(last);
  }
  if (typeof raw.response === "string") return raw.response;
  if (typeof raw.result === "string") return raw.result;
  return JSON.stringify(raw);
}

function formatFrameworkOutput(raw: any, fallbackModel?: string): FrameworkOutput {
  if (typeof raw === "string") {
    return { text: raw, model: fallbackModel, raw };
  }
  if (raw && typeof raw === "object" && typeof raw.text === "string" && ("steps" in raw || "data" in raw || "toolCalls" in raw)) {
    return {
      text: raw.text,
      data: raw.data,
      steps: Array.isArray(raw.steps) ? raw.steps : undefined,
      toolCalls: typeof raw.toolCalls === "number" ? raw.toolCalls : undefined,
      model: raw.model || fallbackModel,
      raw: raw.raw ?? raw
    };
  }
  return {
    text: extractTextFromResult(raw),
    data: raw && typeof raw === "object" && "data" in raw ? raw.data : undefined,
    steps: Array.isArray(raw?.steps) ? raw.steps : undefined,
    model: raw?.model || fallbackModel,
    raw
  };
}

function detectInstanceKind(instance: any): "mastra" | "ai-sdk" | "langchain" | "liate-like" | "fn" {
  if (typeof instance === "function") return "fn";
  if (instance && typeof instance.invoke === "function") return "langchain";
  if (instance && typeof instance.generate === "function") {
    // Vercel AI SDK ToolLoopAgent commonly exposes version: "agent-v1" or settings
    if (instance.version === "agent-v1" || ("tools" in instance && "settings" in instance && !("llm" in instance))) {
      return "ai-sdk";
    }
    return "mastra";
  }
  if (instance && typeof instance.run === "function") return "liate-like";
  throw new Error("[Liate Framework Error]: Could not detect a runnable method (.generate, .invoke, .run, or callable) on framework instance.");
}

async function consumeStreamText(streamLike: any, onToken?: (chunk: string) => void): Promise<string> {
  const source = streamLike?.textStream ?? streamLike?.fullStream ?? streamLike;
  if (!source || typeof source[Symbol.asyncIterator] !== "function") {
    return extractTextFromResult(streamLike);
  }
  let full = "";
  for await (const chunk of source) {
    const token =
      typeof chunk === "string"
        ? chunk
        : chunk?.type === "text-delta"
          ? String(chunk.textDelta ?? chunk.text ?? "")
          : typeof chunk?.text === "string"
            ? chunk.text
            : typeof chunk?.content === "string"
              ? chunk.content
              : "";
    if (token) {
      full += token;
      onToken?.(token);
    }
  }
  return full;
}

function toSandboxConfig(sandbox?: Partial<SandboxConfig>): SandboxConfig | undefined {
  if (!sandbox) return undefined;
  return {
    allowedDomains: sandbox.allowedDomains || [],
    denyNetwork: sandbox.denyNetwork ?? false,
    env: sandbox.env || {},
    ...sandbox
  };
}

function runProcessWithJsonStdin(
  command: string,
  args: string[],
  stdinJson: Record<string, any>,
  options: {
    cwd: string;
    env: Record<string, string>;
    timeoutMs: number;
    sandbox?: Partial<SandboxConfig>;
  }
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  if (options.sandbox?.denyFs) {
    throw new Error(`Layer [E] Sandbox Violation: Subprocess execution '${command}' blocked because denyFs is enabled.`);
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      shell: false,
      stdio: ["pipe", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = options.timeoutMs > 0
      ? setTimeout(() => {
          if (settled) return;
          settled = true;
          try {
            child.kill("SIGTERM");
          } catch {}
          rejectPromise(new Error(`[Liate Framework Error]: Subprocess '${command}' timed out after ${options.timeoutMs}ms.`));
        }, options.timeoutMs)
      : undefined;

    child.stdout?.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr?.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      rejectPromise(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolvePromise({ stdout, stderr, exitCode: code ?? 1 });
    });

    try {
      child.stdin?.write(JSON.stringify(stdinJson));
      child.stdin?.end();
    } catch {}
  });
}

/**
 * Extensible Layer [A].framework Adapter Registry.
 * Registers built-in and developer-defined external framework adapters cleanly.
 */
export class FrameworkRegistry {
  private static customAdapters = new Map<string, CustomFrameworkHandler>();

  public static register(type: string, handler: CustomFrameworkHandler): void {
    this.customAdapters.set(type.toLowerCase(), handler);
  }

  public static unregister(type: string): boolean {
    return this.customAdapters.delete(type.toLowerCase());
  }

  public static get(type: string): CustomFrameworkHandler | undefined {
    return this.customAdapters.get(type.toLowerCase());
  }

  public static list(): string[] {
    return [
      "mastra",
      "ai-sdk",
      "vercel-ai",
      "langchain",
      "langgraph",
      "crewai",
      "pydantic-ai",
      "autogen",
      "python",
      "http",
      "command",
      "custom",
      ...Array.from(this.customAdapters.keys())
    ];
  }
}

/**
 * Executes an external agent framework declared on Layer [A].framework (`liate.json` or `class extends liate`).
 */
export class FrameworkRunner {
  private static async loadModuleTarget(config: FrameworkConfig, cwd: string): Promise<any> {
    if (config.instance) return config.instance;
    const modSpec = config.module || config.file;
    if (!modSpec) {
      throw new Error("[Liate Framework Error]: Expected 'instance', 'module', or 'file' in Layer [A].framework.");
    }

    const isLocalPath = modSpec.startsWith("./") || modSpec.startsWith("../") || isAbsolute(modSpec);
    let mod: any;
    if (isLocalPath) {
      const absPath = isAbsolute(modSpec) ? modSpec : resolve(cwd, modSpec);
      if (!existsSync(absPath)) {
        throw new Error(`[Liate Framework Error]: Target module '${modSpec}' not found at ${absPath}.`);
      }
      mod = await import(pathToFileURL(absPath).href);
    } else {
      mod = await import(modSpec);
    }
    return resolveLoadedTarget(mod, config.export || config.symbol);
  }

  public static async execute(
    spec: FrameworkSpec,
    input: string,
    ctx: FrameworkExecutionContext
  ): Promise<FrameworkOutput> {
    const config = normalizeFrameworkConfig(spec);
    const type = String(config.type || "auto").toLowerCase();
    const baseRoot = ctx.baseDir || process.cwd();
    const cwd = config.cwd ? resolve(baseRoot, config.cwd) : baseRoot;
    const timeoutMs = config.timeoutMs ?? 60_000;

    // 1. User-registered custom adapter takes priority
    const registered = FrameworkRegistry.get(type);
    if (registered) {
      const res = await registered(input, config, ctx);
      return formatFrameworkOutput(res, ctx.model);
    }

    // 2. Inline execute handler
    if (type === "custom" && typeof config.execute === "function") {
      const res = await config.execute(input, ctx);
      return formatFrameworkOutput(res, ctx.model);
    }

    // 3. Remote HTTP / Webhook agent endpoint
    if (type === "http") {
      if (!config.url) {
        throw new Error("[Liate Framework Error]: Layer [A].framework type 'http' requires 'url'.");
      }
      const sandboxCfg = toSandboxConfig(ctx.sandbox);
      if (sandboxCfg) assertSandboxNetworkAllowed(config.url, sandboxCfg);
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      for (const [k, v] of Object.entries(config.headers || {})) {
        headers[k] = interpolateEnvVars(String(v), ctx.env);
      }
      const response = await fetch(config.url, {
        method: (config.method || "POST").toUpperCase(),
        headers,
        body: JSON.stringify({
          input,
          prompt: input,
          agentName: ctx.agentName,
          model: ctx.model,
          context: ctx.context,
          state: ctx.state
        }),
        signal: ctx.signal ?? AbortSignal.timeout(timeoutMs)
      });
      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        throw new Error(`[Liate Framework HTTP ${response.status}]: ${bodyText || response.statusText}`);
      }
      const ctype = response.headers.get("content-type") || "";
      const payload = ctype.includes("application/json") ? await response.json() : await response.text();
      return formatFrameworkOutput(payload, ctx.model);
    }

    // 4. Python Agent Frameworks (CrewAI, PydanticAI, AutoGen, LangGraph Python, or custom script)
    if (type === "python" || type === "crewai" || type === "pydantic-ai" || type === "autogen") {
      const targetFile = config.file || config.module;
      if (!targetFile) {
        throw new Error(`[Liate Framework Error]: Layer [A].framework type '${type}' requires 'file' or 'module'.`);
      }
      const sandboxCfg = toSandboxConfig(ctx.sandbox);
      if (sandboxCfg && (targetFile.endsWith(".py") || targetFile.includes("/") || targetFile.includes("\\"))) {
        assertSandboxPathAllowed(targetFile, "read", sandboxCfg);
      }
      const pythonBin = config.pythonBin || process.env.PYTHON_BIN || "python";
      const { stdout, stderr, exitCode } = await runProcessWithJsonStdin(
        pythonBin,
        ["-c", PYTHON_BRIDGE_SCRIPT],
        {
          target: targetFile,
          symbol: config.export || config.symbol,
          type,
          input,
          cwd,
          model: ctx.model,
          context: ctx.context
        },
        { cwd, env: ctx.env, timeoutMs, sandbox: ctx.sandbox }
      );
      if (exitCode !== 0) {
        throw new Error(`[Liate Framework Python Error]: ${stderr.trim() || stdout.trim() || `Exit code ${exitCode}`}`);
      }
      const lastLine = stdout.trim().split(/\r?\n/).filter(Boolean).pop() || "{}";
      try {
        return formatFrameworkOutput(JSON.parse(lastLine), ctx.model);
      } catch {
        return formatFrameworkOutput(stdout.trim(), ctx.model);
      }
    }

    // 5. Generic CLI / Command Bridge
    if (type === "command") {
      if (!config.command) {
        throw new Error("[Liate Framework Error]: Layer [A].framework type 'command' requires 'command'.");
      }
      const { stdout, stderr, exitCode } = await runProcessWithJsonStdin(
        config.command,
        config.args || [],
        { input, prompt: input, agentName: ctx.agentName, model: ctx.model, context: ctx.context, state: ctx.state },
        { cwd, env: ctx.env, timeoutMs, sandbox: ctx.sandbox }
      );
      if (exitCode !== 0) {
        throw new Error(`[Liate Framework Command Error]: ${stderr.trim() || stdout.trim() || `Exit code ${exitCode}`}`);
      }
      const trimmed = stdout.trim();
      try {
        return formatFrameworkOutput(JSON.parse(trimmed), ctx.model);
      } catch {
        return formatFrameworkOutput(trimmed, ctx.model);
      }
    }

    // 6. JS / TS Frameworks (Mastra, Vercel AI SDK ToolLoopAgent, LangGraph, LangChain, custom)
    const target = await this.loadModuleTarget(config, cwd);
    const kind =
      type === "mastra"
        ? "mastra"
        : type === "ai-sdk" || type === "vercel-ai"
          ? "ai-sdk"
          : type === "langchain" || type === "langgraph"
            ? "langchain"
            : detectInstanceKind(target);

    if (kind === "fn") {
      const res = await target(input, ctx, config.options);
      return formatFrameworkOutput(res, ctx.model);
    }

    if (kind === "mastra") {
      if (ctx.onToken && typeof target.stream === "function") {
        const streamed = await target.stream(input, config.options);
        const text = await consumeStreamText(streamed, ctx.onToken);
        return { text, model: ctx.model, raw: streamed };
      }
      const res = await target.generate(input, config.options);
      return formatFrameworkOutput(res, ctx.model);
    }

    if (kind === "ai-sdk") {
      const payload = { prompt: input, ...(config.options || {}) };
      if (ctx.onToken && typeof target.stream === "function") {
        const streamed = await target.stream(payload);
        const text = await consumeStreamText(streamed, ctx.onToken);
        return { text, model: ctx.model, raw: streamed };
      }
      const res = await target.generate(payload);
      return formatFrameworkOutput(res, ctx.model);
    }

    if (kind === "langchain") {
      const invokePayload = config.options?.inputShape === "messages-only"
        ? { messages: [{ role: "user", content: input }] }
        : { messages: [{ role: "user", content: input }], input };
      const res = await target.invoke(invokePayload, config.options?.invokeConfig);
      return formatFrameworkOutput(res, ctx.model);
    }

    if (kind === "liate-like") {
      const res = await target.run(input, { ...config.options, onToken: ctx.onToken });
      return formatFrameworkOutput(res, ctx.model);
    }

    throw new Error(`[Liate Framework Error]: Unsupported framework type '${type}'.`);
  }
}
