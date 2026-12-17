/**
 * Layer [E] Environment Structured Agent Logger (`logs.ts`)
 *
 * Append-only JSONL execution, tool, LLM, orchestration, and HITL audit logging
 * with automatic Layer [E] secret redaction, filtering, and disk persistence (`.liate/logs`).
 */

import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { appendJsonlLineSync, resolveLiateSubdir, sanitizeFileSlug } from "@/core/fs";
import { isEdgeReadonlyRuntime, isTestEnvironment } from "@/layers/agent/checkpoint/store";
import { containsLiveJsRuntimeValues, rustOmRedactValue } from "@/core/rust-bridge";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogsConfig {
  target?: boolean | string;
  dir?: string;
  level?: LogLevel;
  console?: boolean;
}

export interface AgentLogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  agentName: string;
  event: string;
  runId?: string;
  traceId?: string;
  sessionId?: string;
  durationMs?: number;
  message?: string;
  data?: Record<string, any>;
}

export interface LogQueryFilter {
  agentName?: string;
  runId?: string;
  traceId?: string;
  sessionId?: string;
  level?: LogLevel;
  minLevel?: LogLevel;
  event?: string;
  since?: string | number;
  limit?: number;
}

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
};

/**
 * Resolves the active agent logs directory.
 * Persists to `.liate/logs` in real CLI/server/SDK runs while staying in-memory during automated tests
 * or when `LIATE_LOG_DIR=:memory:`.
 */
export function resolveDefaultLogsDir(): string | undefined {
  const envDir = process.env.LIATE_LOG_DIR?.trim();
  if (envDir) {
    return envDir === ":memory:" ? undefined : resolve(process.cwd(), envDir);
  }
  return isTestEnvironment() || isEdgeReadonlyRuntime() ? undefined : resolveLiateSubdir("logs");
}

function toJsonSafeRedactionInput(value: any, seen = new WeakSet<object>()): any {
  if (value === null || value === undefined) return value;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => toJsonSafeRedactionInput(item, seen));
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = toJsonSafeRedactionInput(v, seen);
  }
  return out;
}

/**
 * Recursively redacts credentials and registered secret values via Rust `liate-om::redact_value`.
 */
export function redactLogData(value: any, secretValues: Iterable<string> = []): any {
  const secrets = Array.isArray(secretValues)
    ? secretValues
    : Array.from(secretValues).filter((s) => typeof s === "string" && s.length >= 6);

  if (value === null || value === undefined) return value;
  if (typeof value === "number" || typeof value === "boolean") return value;

  const jsonSafe = containsLiveJsRuntimeValues(value) ? toJsonSafeRedactionInput(value) : value;
  const rustRedacted = rustOmRedactValue(jsonSafe, secrets);
  if (rustRedacted === null) {
    throw new Error("[Liate OM Error]: Rust Core engine (liate.wasm) is required for log redaction. Run 'bun run build:rust'.");
  }
  return rustRedacted;
}

export class AgentLogger {
  private readonly dirPath?: string;
  private readonly filePath?: string;
  private readonly minLevel: LogLevel;
  private readonly echoConsole: boolean;
  private readonly disabled: boolean;
  private readonly secretValues: Set<string> = new Set();
  private memoryEntries: AgentLogEntry[] = [];

  constructor(target?: boolean | string | LogsConfig, secretValues: Iterable<string> = []) {
    for (const s of secretValues) {
      if (typeof s === "string" && s.length >= 6) {
        this.secretValues.add(s);
      }
    }

    const envLevel = (process.env.LIATE_LOG_LEVEL || "").trim().toLowerCase() as LogLevel;
    const defaultLevel: LogLevel = envLevel in LEVEL_RANK ? envLevel : "info";

    if (target === false) {
      this.disabled = true;
      this.minLevel = defaultLevel;
      this.echoConsole = false;
      return;
    }

    this.disabled = false;
    let rawTarget: boolean | string | undefined;
    let cfgLevel: LogLevel | undefined;
    let echoConsole = process.env.LIATE_LOG_CONSOLE === "true";

    if (target && typeof target === "object") {
      rawTarget = target.target ?? target.dir;
      cfgLevel = target.level;
      if (target.console !== undefined) echoConsole = Boolean(target.console);
      if (target.target === false) {
        this.disabled = true;
      }
    } else {
      rawTarget = target;
    }

    this.minLevel = cfgLevel && cfgLevel in LEVEL_RANK ? cfgLevel : defaultLevel;
    this.echoConsole = echoConsole;

    if (rawTarget === undefined) {
      const def = resolveDefaultLogsDir();
      if (def) this.dirPath = def;
      return;
    }

    if (rawTarget === true) {
      this.dirPath = resolveLiateSubdir("logs");
      return;
    }

    if (typeof rawTarget === "string") {
      const cleaned = rawTarget.trim();
      if (!cleaned || cleaned === ":memory:") {
        return;
      }
      const abs = isAbsolute(cleaned) ? cleaned : resolve(process.cwd(), cleaned);
      const ext = extname(abs).toLowerCase();
      if (ext === ".jsonl" || ext === ".log") {
        this.filePath = abs;
      } else {
        this.dirPath = abs;
      }
    }
  }

  public registerSecrets(values: Iterable<string | undefined>): void {
    for (const val of values) {
      if (typeof val === "string" && val.length >= 6) {
        this.secretValues.add(val);
      }
    }
  }

  public getDirectory(): string | undefined {
    return this.dirPath;
  }

  public getLogFilePath(agentName?: string): string | undefined {
    if (this.filePath) return this.filePath;
    if (!this.dirPath) return undefined;
    const slug = sanitizeFileSlug(agentName || "agent", "agent");
    return join(this.dirPath, `${slug}.jsonl`);
  }

  private shouldLog(level: LogLevel): boolean {
    if (this.disabled) return false;
    return LEVEL_RANK[level] >= LEVEL_RANK[this.minLevel];
  }

  public write(entry: {
    level?: LogLevel;
    agentName: string;
    event: string;
    runId?: string;
    traceId?: string;
    sessionId?: string;
    durationMs?: number;
    message?: string;
    data?: Record<string, any>;
  }): AgentLogEntry | undefined {
    const level: LogLevel = entry.level || "info";
    if (!this.shouldLog(level)) return undefined;

    const secrets = Array.from(this.secretValues);
    const fullEntry: AgentLogEntry = {
      id: `log_${randomUUID()}`,
      timestamp: new Date().toISOString(),
      level,
      agentName: entry.agentName,
      event: entry.event,
      ...(entry.runId ? { runId: entry.runId } : {}),
      ...(entry.traceId ? { traceId: entry.traceId } : {}),
      ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
      ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
      ...(entry.message !== undefined ? { message: redactLogData(entry.message, secrets) } : {}),
      ...(entry.data !== undefined ? { data: redactLogData(entry.data, secrets) } : {})
    };

    this.memoryEntries.push(fullEntry);
    if (this.memoryEntries.length > 5000) {
      this.memoryEntries.splice(0, this.memoryEntries.length - 5000);
    }

    const outPath = this.getLogFilePath(entry.agentName);
    if (outPath) {
      try {
        appendJsonlLineSync(outPath, fullEntry);
      } catch (err: any) {
        if (err?.code !== "EPERM" && err?.code !== "EROFS" && err?.code !== "ENOSYS" && err?.code !== "EACCES" && err?.code !== "EINVAL") {
          throw err;
        }
      }
    }

    if (this.echoConsole) {
      const suffix = fullEntry.message ? `: ${fullEntry.message}` : "";
      const dur = fullEntry.durationMs !== undefined ? ` (${fullEntry.durationMs}ms)` : "";
      const line = `[Liate:${fullEntry.level.toUpperCase()}] [${fullEntry.agentName}] ${fullEntry.event}${dur}${suffix}`;
      if (level === "error") console.error(line);
      else if (level === "warn") console.warn(line);
      else console.log(line);
    }

    return fullEntry;
  }

  public debug(agentName: string, event: string, data?: Record<string, any>, meta?: Partial<AgentLogEntry>) {
    return this.write({ ...meta, level: "debug", agentName, event, data });
  }

  public info(agentName: string, event: string, data?: Record<string, any>, meta?: Partial<AgentLogEntry>) {
    return this.write({ ...meta, level: "info", agentName, event, data });
  }

  public warn(agentName: string, event: string, data?: Record<string, any>, meta?: Partial<AgentLogEntry>) {
    return this.write({ ...meta, level: "warn", agentName, event, data });
  }

  public error(agentName: string, event: string, data?: Record<string, any>, meta?: Partial<AgentLogEntry>) {
    return this.write({ ...meta, level: "error", agentName, event, data });
  }

  private readDiskEntries(agentName?: string): AgentLogEntry[] {
    const files: string[] = [];
    if (this.filePath) {
      if (existsSync(this.filePath)) files.push(this.filePath);
    } else if (this.dirPath && existsSync(this.dirPath)) {
      if (agentName) {
        const direct = join(this.dirPath, `${sanitizeFileSlug(agentName, "agent")}.jsonl`);
        if (existsSync(direct)) files.push(direct);
      } else {
        for (const f of readdirSync(this.dirPath)) {
          if (f.endsWith(".jsonl") || f.endsWith(".log")) {
            files.push(join(this.dirPath, f));
          }
        }
      }
    }

    const parsed: AgentLogEntry[] = [];
    for (const file of files) {
      const content = readFileSync(file, "utf-8");
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        parsed.push(JSON.parse(trimmed) as AgentLogEntry);
      }
    }
    parsed.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    return parsed;
  }

  public query(filter: LogQueryFilter = {}): AgentLogEntry[] {
    const sourceEntries =
      this.filePath || this.dirPath
        ? this.readDiskEntries(filter.agentName)
        : [...this.memoryEntries];

    const minRank = filter.minLevel ? LEVEL_RANK[filter.minLevel] : undefined;
    const sinceMs =
      filter.since !== undefined
        ? (typeof filter.since === "number" ? filter.since : Date.parse(filter.since))
        : undefined;

    let filtered = sourceEntries.filter((e) => {
      if (filter.agentName && e.agentName !== filter.agentName) return false;
      if (filter.runId && e.runId !== filter.runId) return false;
      if (filter.traceId && e.traceId !== filter.traceId) return false;
      if (filter.sessionId && e.sessionId !== filter.sessionId) return false;
      if (filter.event && e.event !== filter.event) return false;
      if (filter.level && e.level !== filter.level) return false;
      if (minRank !== undefined && LEVEL_RANK[e.level] < minRank) return false;
      if (sinceMs !== undefined && !Number.isNaN(sinceMs) && Date.parse(e.timestamp) < sinceMs) return false;
      return true;
    });

    if (filter.limit !== undefined && filter.limit > 0 && filtered.length > filter.limit) {
      filtered = filtered.slice(filtered.length - filter.limit);
    }

    return filtered;
  }

  public clear(agentName?: string): void {
    if (agentName) {
      this.memoryEntries = this.memoryEntries.filter((e) => e.agentName !== agentName);
      const file = this.getLogFilePath(agentName);
      if (file && !this.filePath && existsSync(file)) {
        rmSync(file, { force: true });
      }
      return;
    }

    this.memoryEntries = [];
    if (this.filePath && existsSync(this.filePath)) {
      rmSync(this.filePath, { force: true });
    } else if (this.dirPath && existsSync(this.dirPath)) {
      for (const f of readdirSync(this.dirPath)) {
        if (f.endsWith(".jsonl") || f.endsWith(".log")) {
          rmSync(join(this.dirPath, f), { force: true });
        }
      }
    }
  }
}

export const defaultAgentLogger = new AgentLogger(resolveDefaultLogsDir());

export function listLoggedAgents(logger: AgentLogger = defaultAgentLogger): string[] {
  const dir = logger.getDirectory();
  if (!dir || !existsSync(dir)) {
    const names = new Set(logger.query().map((e) => e.agentName));
    return Array.from(names).sort();
  }
  return readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => basename(f, ".jsonl"))
    .sort();
}
