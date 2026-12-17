import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { liate } from "@/core/om";
import { validateDAG } from "@/layers/agent/orchestration/dag";
import { Session } from "@/layers/integration/memory/session";
import { CronScheduler } from "@/runtime/cron";
import { DurableRunStore, type DurableRunRecord } from "@/layers/agent/checkpoint/durable";
import {
  CheckpointStore,
  defaultCheckpointStore,
  isEdgeReadonlyRuntime,
  isTestEnvironment,
  type CheckpointSnapshot
} from "@/layers/agent/checkpoint/store";

let activeAgent: liate | null = null;
export const activeSessions = new Map<string, Session>();
export const defaultLiatePath = resolve(process.cwd(), "liate.json");
export const defaultTsPath = resolve(process.cwd(), "agent.ts");
export const defaultSpecPath = resolve(process.cwd(), "agent.json");

export function getActiveAgent(): liate | null {
  return activeAgent;
}

export function getDefaultAgentPath(): string | undefined {
  const cwd = process.cwd();
  if (existsSync(resolve(cwd, "liate.json"))) return "liate.json";
  if (existsSync(resolve(cwd, "agent.ts"))) return "agent.ts";
  if (existsSync(resolve(cwd, "agent.json"))) return "agent.json";
  return undefined;
}

export function resolveRuntimeDurableTarget(): string {
  const envDb = process.env.LIATE_DURABLE_DB?.trim();
  if (envDb) return envDb;
  return isTestEnvironment() || isEdgeReadonlyRuntime() ? ":memory:" : ".liate/durable.db";
}

export const sharedDurableStore = new DurableRunStore(resolveRuntimeDurableTarget());
export const sharedScheduler = new CronScheduler(sharedDurableStore);

export async function getOrLoadAgent(
  customSpec?: any,
  customPath?: string,
  resolvedKeys?: Record<string, string>
): Promise<liate> {
  if (customSpec) {
    const specCopy = typeof customSpec === "object" ? { ...customSpec } : customSpec;
    if (resolvedKeys && typeof resolvedKeys === "object" && Object.keys(resolvedKeys).length > 0 && typeof specCopy === "object") {
      const envKey = specCopy.E !== undefined ? "E" : specCopy.Environment !== undefined ? "Environment" : "environment";
      specCopy[envKey] = { ...(specCopy[envKey] || {}), ...resolvedKeys };
    }
    return liate.from(specCopy);
  }

  const cwd = process.cwd();
  const targetPath = customPath
    ? resolve(cwd, customPath)
    : (() => {
        const liateFile = resolve(cwd, "liate.json");
        if (existsSync(liateFile)) return liateFile;
        const tsFile = resolve(cwd, "agent.ts");
        if (existsSync(tsFile)) return tsFile;
        return resolve(cwd, "agent.json");
      })();

  if (activeAgent && !customPath) {
    return activeAgent;
  }

  if (existsSync(targetPath)) {
    const loaded = await liate.load(targetPath);
    if (!customPath) {
      activeAgent = loaded;
    }
    return loaded;
  }

  const envModel = process.env.LIATE_MODEL?.trim();
  if (!envModel) {
    throw new Error(
      "No liate.json / agent.json found and LIATE_MODEL is not set. Pass 'spec'/'module' or 'path' in request body, or set LIATE_MODEL."
    );
  }
  return liate.from({
    L: envModel,
    A: { name: "liate-edge-agent", intent: "Liate Edge Agent Runtime" },
    E: {}
  });
}

export async function bootScheduledAgent(): Promise<void> {
  if (!getDefaultAgentPath()) return;
  try {
    const agent = await getOrLoadAgent();
    const runner = await agent.getRunner();
    const schedule = runner.getSchedule();
    if (schedule) {
      await sharedScheduler.register(runner.name, schedule, (prompt) => runner.run(prompt));
      sharedScheduler.start();
    }
  } catch (err: any) {
    console.error(`[Liate Scheduler Error]: Failed to boot scheduled agent: ${err?.message || err}`);
  }
}

export async function listRuntimeCheckpoints(
  status?: CheckpointSnapshot["status"],
  agentName?: string,
  dir?: string
): Promise<{ checkpoints: CheckpointSnapshot[]; pausedCount: number }> {
  const stores: CheckpointStore[] = [dir ? new CheckpointStore(dir) : defaultCheckpointStore];
  if (activeAgent && !dir) {
    try {
      const runnerStore = await activeAgent.getCheckpointStore();
      if (runnerStore !== defaultCheckpointStore) {
        stores.push(runnerStore);
      }
    } catch {
      // Ignore uninitialized active agent store when listing default checkpoints
    }
  }

  const byId = new Map<string, CheckpointSnapshot>();
  for (const store of stores) {
    for (const snap of store.list({ agentName })) {
      if (!byId.has(snap.checkpointId)) {
        byId.set(snap.checkpointId, CheckpointStore.redactSnapshot(snap));
      }
    }
  }

  const all = Array.from(byId.values()).sort((a, b) =>
    (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)
  );
  const pausedCount = all.filter((s) => s.status === "paused").length;
  const filtered = status ? all.filter((s) => s.status === status) : all;
  return { checkpoints: filtered, pausedCount };
}

export async function getFlowsSnapshot(customPath?: string): Promise<{
  agentName?: string;
  workflowSteps?: any[];
  dagSpec?: any;
  dagWaves?: string[][];
  graphSpec?: any;
  planInfo?: { config?: any; explicitPlan?: any };
  durableRuns: DurableRunRecord[];
}> {
  let agentName: string | undefined;
  let workflowSteps: any[] | undefined;
  let dagSpec: any;
  let dagWaves: string[][] | undefined;
  let graphSpec: any;
  let planInfo: { config?: any; explicitPlan?: any } | undefined;
  const runMap = new Map<string, DurableRunRecord>();

  const targetAgent = customPath
    ? await liate.load(resolve(process.cwd(), customPath))
    : (activeAgent || (getDefaultAgentPath() ? await getOrLoadAgent() : null));

  if (targetAgent) {
    try {
      const runner = await targetAgent.getRunner();
      agentName = runner.name;
      workflowSteps = runner.getWorkflowSpec();
      dagSpec = runner.getDAGSpec();
      if (dagSpec) {
        dagWaves = validateDAG(dagSpec).waves;
      }
      graphSpec = runner.getGraphSpec();
      const pInfo = runner.getPlanConfig();
      if (pInfo.config || pInfo.explicitPlan) {
        planInfo = pInfo;
      }
      const agentStore = runner.getDurableStore();
      if (agentStore) {
        for (const r of await agentStore.listRuns(agentName)) {
          runMap.set(r.runId, r);
        }
      }
    } catch {
      // Ignore topology inspection error when agent is not configured
    }
  }

  for (const r of await sharedDurableStore.listRuns()) {
    if (!runMap.has(r.runId)) {
      runMap.set(r.runId, r);
    }
  }

  const durableRuns = Array.from(runMap.values()).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
  return { agentName, workflowSteps, dagSpec, dagWaves, graphSpec, planInfo, durableRuns };
}
