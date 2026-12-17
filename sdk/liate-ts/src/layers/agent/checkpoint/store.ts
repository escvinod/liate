import { existsSync, readdirSync, rmSync } from "node:fs";
import { resolve, join, dirname, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { readJsonSafeSync, resolveLiateSubdir, writeJsonAtomicSync } from "@/core/fs";
import type { AgentStep, ToolCall } from "@/layers/agent/types";
import type { AgentMessage } from "@/layers/integration/types";
import { redactLogData } from "@/layers/environment/logs";

export interface ApprovalDecision {
  approved: boolean;
  reason?: string;
  /** Optional modified arguments keyed by tool call ID or tool name */
  updatedArgs?: Record<string, Record<string, any>>;
}

export interface CheckpointSnapshot {
  checkpointId: string;
  agentName: string;
  sessionId?: string;
  step: number;
  maxSteps: number;
  model: string;
  systemInstruction: string;
  messages: AgentMessage[];
  steps: AgentStep[];
  pendingToolCalls: ToolCall[];
  status: "paused" | "completed" | "rejected";
  createdAt: string;
  updatedAt: string;
}

/**
 * Layer [A] Durable Checkpoint & Human-in-the-Loop (HITL) Store
 * Persists suspended ReAct loop state in memory and optionally to disk (`.liate/checkpoints`).
 */
export class CheckpointStore {
  private static memoryMap = new Map<string, CheckpointSnapshot>();
  private readonly dirPath?: string;

  constructor(dirPath?: string) {
    this.dirPath = dirPath ? resolve(process.cwd(), dirPath) : undefined;
  }

  public createId(): string {
    return `chk_${randomUUID()}`;
  }

  public save(snapshot: CheckpointSnapshot): CheckpointSnapshot {
    const updated: CheckpointSnapshot = {
      ...snapshot,
      updatedAt: new Date().toISOString()
    };
    CheckpointStore.memoryMap.set(updated.checkpointId, updated);

    if (this.dirPath) {
      const file = join(this.dirPath, `${updated.checkpointId}.json`);
      writeJsonAtomicSync(file, updated, true);
    }
    return updated;
  }

  public get(checkpointId: string): CheckpointSnapshot | null {
    if (this.dirPath) {
      const file = join(this.dirPath, `${checkpointId}.json`);
      const parsed = readJsonSafeSync<CheckpointSnapshot>(file);
      if (parsed) {
        CheckpointStore.memoryMap.set(checkpointId, parsed);
        return parsed;
      }
      return null;
    }

    return CheckpointStore.memoryMap.get(checkpointId) || null;
  }

  public list(filter?: { status?: CheckpointSnapshot["status"]; agentName?: string }): CheckpointSnapshot[] {
    let items: CheckpointSnapshot[];
    if (this.dirPath && existsSync(this.dirPath)) {
      const diskItems: CheckpointSnapshot[] = [];
      for (const f of readdirSync(this.dirPath)) {
        if (f.endsWith(".json")) {
          const item = this.get(f.slice(0, -5));
          if (item) diskItems.push(item);
        }
      }
      items = diskItems;
    } else {
      items = Array.from(CheckpointStore.memoryMap.values());
    }

    if (filter?.status) {
      items = items.filter((s) => s.status === filter.status);
    }
    if (filter?.agentName) {
      items = items.filter((s) => s.agentName === filter.agentName);
    }
    return items.sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
  }

  public static redactSnapshot(
    snapshot: CheckpointSnapshot,
    secretValues: Iterable<string> = []
  ): CheckpointSnapshot {
    return {
      ...snapshot,
      pendingToolCalls: redactLogData(snapshot.pendingToolCalls, secretValues),
      messages: redactLogData(snapshot.messages, secretValues),
      steps: redactLogData(snapshot.steps, secretValues)
    };
  }

  public delete(checkpointId: string): void {
    CheckpointStore.memoryMap.delete(checkpointId);
    if (this.dirPath) {
      const file = join(this.dirPath, `${checkpointId}.json`);
      if (existsSync(file)) {
        rmSync(file, { force: true });
      }
    }
  }
}

export function isEdgeReadonlyRuntime(): boolean {
  const ua = String((globalThis as any).navigator?.userAgent || "");
  if (ua.includes("Cloudflare-Workers")) return true;
  try {
    return process.cwd() === "/bundle";
  } catch {
    return true;
  }
}

export function isTestEnvironment(): boolean {
  if (process.env.NODE_ENV === "test" || process.env.VITEST || process.env.JEST_WORKER_ID) {
    return true;
  }
  const mainScript = String((globalThis as any).Bun?.main || process.argv[1] || "");
  return /\.test\.[tj]sx?$/i.test(mainScript);
}

/**
 * Resolves the default HITL checkpoint directory.
 * Persists to `.liate/checkpoints` in real CLI/server/SDK usage (across restarts even without A.durable),
 * while staying in-memory during automated test runs, edge isolates, or when `LIATE_CHECKPOINT_DIR=:memory:`.
 */
export function resolveDefaultCheckpointDir(): string | undefined {
  const envDir = process.env.LIATE_CHECKPOINT_DIR?.trim();
  if (envDir) {
    return envDir === ":memory:" ? undefined : resolve(process.cwd(), envDir);
  }
  return isTestEnvironment() || isEdgeReadonlyRuntime() ? undefined : resolveLiateSubdir("checkpoints");
}

export const defaultCheckpointStore = new CheckpointStore(resolveDefaultCheckpointDir());

/**
 * Resolves a disk-backed HITL checkpoint directory matching Layer [A].durable config.
 * Returns undefined for non-durable or `:memory:` configurations so tests remain side-effect-free.
 */
export function resolveCheckpointDir(durableTarget?: boolean | string): string | undefined {
  if (!durableTarget) return undefined;
  if (durableTarget === true) {
    return resolveLiateSubdir("checkpoints");
  }
  const cleaned = durableTarget.trim().replace(/^sqlite:\/\//, "");
  if (!cleaned) {
    return resolveLiateSubdir("checkpoints");
  }
  if (cleaned === ":memory:") {
    return undefined;
  }
  const dbPath = isAbsolute(cleaned) ? cleaned : resolve(process.cwd(), cleaned);
  return join(dirname(dbPath), "checkpoints");
}
