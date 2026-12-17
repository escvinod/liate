import { Agent } from "@/layers/agent/harness/agent";
import type { AgentRunResult, AgentExecutionOptions } from "@/layers/agent/types";
import type { AgentModule } from "@/core/spec";
import { AGENT_ENTRY_FILES, AGENT_SPEC_FILES, isMultiModelMap } from "@/core/spec";
import { AUM } from "@/core/aum";
import { ToolRegistry } from "@/layers/tools/registry/resolver";
import { EnvironmentResolver } from "@/layers/environment/resolver";
import type { AgentLogger, AgentLogEntry, LogQueryFilter } from "@/layers/environment/logs";
import { IntegrationResolver } from "@/layers/integration/resolver";
import { rustOmPrepareRun } from "@/core/rust-bridge";

export * from "@/core/spec";
export * from "@/core/aum";

/**
 * OpenLiate Core Orchestration Module (OM)
 *
 * "Where a Class is an Agent"
 *
 * Canonical Layer Properties: llm · integration · agent · tools · environment
 * (Also supports 1-letter shorthand `L · I · A · T · E` and TitleCase `LLM · Integration · Agent · Tools · Environment`)
 */
export class liate {
  // 1. Canonical Lowercase (default): llm · integration · agent · tools · environment
  public llm?: any;
  public integration?: any;
  public agent?: any;
  public tools?: any;
  public environment?: Record<string, any>;

  // 2. 1-Letter Shorthand: L · I · A · T · E
  public L?: any;
  public I?: any;
  public A?: any;
  public T?: any;
  public E?: Record<string, any>;

  // 3. TitleCase Aliases: LLM · Integration · Agent · Tools · Environment
  public LLM?: any;
  public Integration?: any;
  public Agent?: any;
  public Tools?: any;
  public Environment?: Record<string, any>;

  private _runner?: Agent;
  private _baseDir?: string;

  /**
   * Initializes and returns the underlying Agent harness instance
   */
  public async getRunner(): Promise<Agent> {
    if (!this._runner) {
      const module = this.toModule();
      EnvironmentResolver.loadEnv();

      const rustPlan = rustOmPrepareRun(
        {
          ...(module.L !== undefined ? { L: module.L } : {}),
          A: {
            name: typeof module.A === "object" ? module.A.name : (module.A || this.constructor.name),
            version: typeof module.A === "object" ? (module.A.version || "0.0.1") : "0.0.1",
            maxSteps: typeof module.A === "object" ? module.A.maxSteps : 10,
            ...(typeof module.A === "object" && (module.A as any).framework ? { framework: (module.A as any).framework } : {})
          },
          E: Object.fromEntries(
            Object.entries(module.E || {}).filter(([k, v]) => !(k === "logs" && typeof v !== "string"))
          )
        },
        process.env
      );

      const resolvedEnv = rustPlan ? rustPlan.resolvedEnv : EnvironmentResolver.resolve(module.E || {});

      const memory = IntegrationResolver.resolveMemory(module.I as any);
      const integrationTools = await IntegrationResolver.resolveIntegrationTools(module.I as any, resolvedEnv, this._baseDir);
      const mcpTools = await ToolRegistry.resolveTools(module.T || [], resolvedEnv);
      const tools = [...integrationTools, ...mcpTools];

      const agentName = typeof module.A === "object" ? module.A.name : (module.A || this.constructor.name);
      const agentVersion = typeof module.A === "object" ? (module.A.version || "0.0.1") : "0.0.1";
      const agentIntent = typeof module.A === "object" ? module.A.intent : undefined;
      const maxSteps = typeof module.A === "object" ? module.A.maxSteps : 10;
      const skills = typeof module.A === "object" && Array.isArray(module.A.skills) ? module.A.skills : undefined;
      const subAgents = typeof module.A === "object" && Array.isArray(module.A.subAgents) ? module.A.subAgents : undefined;

      const rawLayerA = (this as any).agent ?? (this as any).A ?? (this as any).Agent;
      const rawFramework = typeof rawLayerA === "object" && rawLayerA !== null ? rawLayerA.framework : undefined;

      // MultiModelMap — no model extraction needed; pass raw layerL
      const rawL = module.L;
      if (!rawL && !rawFramework) {
        throw new Error("[Liate Error]: Missing required Layer [L] model definition (declare 'llm' or 'L'). OpenLiate never hardcodes silent model defaults.");
      }

      // For single-model: extract model string; for multi-model: pass layerL through
      const isMM = rawL ? isMultiModelMap(rawL as any) : false;
      const modelStr = !rawL || isMM
        ? undefined
        : (typeof rawL === "string" ? rawL : rawL?.model);

      if (rawL && !isMM && !modelStr) {
        throw new Error("[Liate Error]: Missing required Layer [L] model definition (declare 'llm' or 'L'). OpenLiate never hardcodes silent model defaults.");
      }

      const modelExtra = rawL && typeof rawL === "object" && !isMM
        ? (({ model: _m, ...rest }) => rest)(rawL as any)
        : {};

      const rawTeam = typeof rawLayerA === "object" && rawLayerA !== null ? rawLayerA.team : undefined;

      this._runner = new Agent({
        name: agentName,
        version: agentVersion,
        intent: agentIntent,
        model: modelStr,
        layerL: rawL,
        maxSteps,
        framework: rawFramework ?? (typeof module.A === "object" ? (module.A as any)?.framework : undefined),
        baseDir: this._baseDir,
        skills,
        memory,
        tools,
        subAgents,
        context: module.I?.context,
        requireApproval: (module.A as any)?.requireApproval,
        outputSchema: (module.A as any)?.outputSchema,
        durable: (module.A as any)?.durable,
        plan: (module.A as any)?.plan,
        workflow: (module.A as any)?.workflow,
        dag: (module.A as any)?.dag,
        graph: (module.A as any)?.graph,
        team: rawTeam ?? (module.A as any)?.team,
        schedule: (module.A as any)?.schedule,
        logs: (module.A as any)?.logs ?? (module.E as any)?.logs,
        logSecrets: Object.values(resolvedEnv),
        env: resolvedEnv,
        ...(rawL && typeof rawL === "object" && !isMM && (rawL as any)?.apiKey ? { apiKey: (rawL as any).apiKey } : {}),
        sandbox: (module.E as any)?.sandbox ?? (module.A as any)?.sandbox,
        ...modelExtra
      } as any);
    }
    return this._runner;
  }

  /**
   * Executes the agent via the native C++23 + Rust engine (`libliate` / `liate.dll`) when loaded on Bun/native hosts.
   */
  public async runNative(input: string, options?: { modelTag?: string }): Promise<AgentRunResult> {
    const { getNativeCppBridge } = await import("@/core/cpp-bridge");
    const bridge = getNativeCppBridge();
    if (!bridge) {
      throw new Error("[Liate C++ Bridge]: Native C++23 library not available in this runtime.");
    }
    const res = bridge.runSpec(this.toModule(), input, options?.modelTag || "");
    if (!res?.ok) {
      throw new Error(res?.error || "[Liate C++ Bridge]: Native execution failed.");
    }
    return {
      text: String(res.text ?? ""),
      steps: [],
      totalSteps: Number(res.stepsCount ?? 0),
      model: String(res.model ?? ""),
      durationMs: Number(res.durationMs ?? 0),
      finishReason: res.paused ? "paused_for_approval" : "stop",
      checkpointId: res.checkpointId,
    };
  }

  /**
   * Executes the agent on a user input via the autonomous ReAct reasoning loop
   */
  public async run(input: string, options?: AgentExecutionOptions): Promise<AgentRunResult> {
    if (options?.useNativeCpp) {
      return this.runNative(input, { modelTag: options.modelTag });
    }
    const runner = await this.getRunner();
    return runner.run(input, options);
  }

  /**
   * Resumes a paused HITL checkpoint after human approval or rejection
   */
  public async resume(
    checkpointId: string,
    decision: { approved: boolean; reason?: string; updatedArgs?: Record<string, Record<string, any>> },
    options?: AgentExecutionOptions
  ): Promise<AgentRunResult> {
    const runner = await this.getRunner();
    return runner.resume(checkpointId, decision, options);
  }

  /**
   * Executes Layer [A].workflow steps with optional SQLite durability
   */
  public async runWorkflow(input: string, options?: AgentExecutionOptions) {
    const runner = await this.getRunner();
    return runner.runWorkflow(input, options);
  }

  /**
   * Resumes a durable workflow run from its last persisted step
   */
  public async resumeWorkflow(runId: string, options?: AgentExecutionOptions) {
    const runner = await this.getRunner();
    return runner.resumeWorkflow(runId, options);
  }

  /**
   * Executes Layer [A].dag (topological parallel waves, strict acyclic)
   */
  public async runDAG(input: string, options?: AgentExecutionOptions) {
    const runner = await this.getRunner();
    return runner.runDAG(input, options);
  }

  /**
   * Resumes a durable DAG run from its last persisted wave/node
   */
  public async resumeDAG(runId: string, options?: AgentExecutionOptions) {
    const runner = await this.getRunner();
    return runner.resumeDAG(runId, options);
  }

  /**
   * Executes Layer [A].graph (directed/cyclic state graph)
   */
  public async runGraph(input: string, options?: AgentExecutionOptions) {
    const runner = await this.getRunner();
    return runner.runGraph(input, options);
  }

  /**
   * Resumes a durable graph run from its last persisted node visit
   */
  public async resumeGraph(runId: string, options?: AgentExecutionOptions) {
    const runner = await this.getRunner();
    return runner.resumeGraph(runId, options);
  }

  /**
   * Executes Layer [A].team multi-agent coordination (supervisor, handoff, swarm, broadcast, pipeline)
   */
  public async runTeam(input: string, options?: AgentExecutionOptions) {
    const runner = await this.getRunner();
    return runner.runTeam(input, options);
  }

  /**
   * Generates an inspectable Plan of steps for the given goal
   */
  public async plan(input: string, options?: AgentExecutionOptions) {
    const runner = await this.getRunner();
    return runner.plan(input, options);
  }

  /**
   * Executes a Plan instance or PlanSpec
   */
  public async executePlan(planInput: any, options?: AgentExecutionOptions) {
    const runner = await this.getRunner();
    return runner.executePlan(planInput, options);
  }

  /**
   * Registers Layer [A].schedule on a CronScheduler backed by DurableRunStore
   */
  public async createScheduler(storePath?: string | boolean) {
    const runner = await this.getRunner();
    const schedule = runner.getSchedule();
    if (!schedule) {
      throw new Error(`[Liate Cron Error]: Agent '${runner.name}' has no Layer [A].schedule defined.`);
    }
    const { CronScheduler } = await import("@/runtime/cron");
    const { DurableRunStore } = await import("@/layers/agent/checkpoint/durable");
    const store = storePath ? new DurableRunStore(storePath) : (runner.getDurableStore() || new DurableRunStore());
    const scheduler = new CronScheduler(store);
    await scheduler.register(runner.name, schedule, (prompt) => runner.run(prompt));
    return scheduler;
  }

  /**
   * Returns the structured Layer [E] logger instance backing this agent
   */
  public async getLogger(): Promise<AgentLogger> {
    const runner = await this.getRunner();
    return runner.getLogger();
  }

  /**
   * Queries structured JSONL execution, tool, LLM, and HITL audit logs for this agent
   */
  public async getLogs(filter?: LogQueryFilter): Promise<AgentLogEntry[]> {
    const runner = await this.getRunner();
    return runner.getLogs(filter);
  }

  /**
   * Returns the active HITL CheckpointStore backing this agent
   */
  public async getCheckpointStore(options?: AgentExecutionOptions) {
    const runner = await this.getRunner();
    return runner.getCheckpointStore(options);
  }

  /**
   * Gracefully closes all background transports, child processes, and MCP connections
   */
  public async close(): Promise<void> {
    await this._runner?.close();
    const { MCP } = await import("@/layers/tools/mcp/client");
    await MCP.closeAll();
  }

  /**
   * Instantiates an agent directly from an Agent Unified Module (AUM), liate.json, or agent.json object
   */
  public static from(spec: any, baseDir?: string): liate {
    const rawTeam =
      spec && typeof spec === "object"
        ? (spec.agent?.team ?? spec.A?.team ?? spec.Agent?.team)
        : undefined;
    const rawFramework =
      spec && typeof spec === "object"
        ? (spec.agent?.framework ?? spec.A?.framework ?? spec.Agent?.framework)
        : undefined;
    const instance = new liate();
    if (baseDir) instance._baseDir = baseDir;
    const parsed = AUM.parse(spec);
    instance.L = parsed.L;
    instance.I = parsed.I;
    instance.A =
      typeof parsed.A === "object" && parsed.A !== null
        ? {
            ...parsed.A,
            ...(rawTeam !== undefined ? { team: rawTeam } : {}),
            ...(rawFramework !== undefined ? { framework: rawFramework } : {})
          }
        : parsed.A;
    instance.T = parsed.T;
    instance.E = parsed.E;
    return instance;
  }

  /**
   * Loads an agent directly from a liate.json / agent.json / agent.ts file path, directory, or hub agent name
   */
  public static async load(filePath: string): Promise<liate> {
    const fs = await import("fs/promises");
    const { existsSync } = await import("fs");
    const path = await import("path");

    const findEntryInDir = (dir: string, candidates: readonly string[]): string | undefined => {
      for (const fname of candidates) {
        const full = path.join(dir, fname);
        if (existsSync(full)) return full;
      }
      return undefined;
    };

    let resolvedPath = path.isAbsolute(filePath) ? filePath : path.resolve(process.cwd(), filePath);

    if (!existsSync(resolvedPath)) {
      const dirMatch = findEntryInDir(resolvedPath, AGENT_ENTRY_FILES);
      if (dirMatch) {
        resolvedPath = dirMatch;
      } else if (!path.isAbsolute(filePath)) {
        const hubMatch = findEntryInDir(path.resolve(process.cwd(), "hub", "agents", filePath), AGENT_SPEC_FILES);
        if (hubMatch) resolvedPath = hubMatch;
      }
    } else {
      const stat = await fs.stat(resolvedPath);
      if (stat.isDirectory()) {
        const nestedMatch = findEntryInDir(resolvedPath, AGENT_ENTRY_FILES);
        if (nestedMatch) resolvedPath = nestedMatch;
      }
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    if (ext === ".ts" || ext === ".js" || ext === ".mjs") {
      await ensureLiatePackageResolution();
      const { pathToFileURL } = await import("url");
      const imported = await import(pathToFileURL(resolvedPath).href);
      return instantiateImportedLiate(imported, resolvedPath);
    }

    const raw = await fs.readFile(resolvedPath, "utf-8");
    const json = ext === ".cpp" ? AUM.parse(raw) : JSON.parse(raw);
    return liate.from(json, path.dirname(resolvedPath));
  }

  /**
   * Exports the declarative L·I·A·T·E Agent Unified Module (AUM) representation
   */
  public toModule(): AgentModule {
    const L = this.L ?? this.LLM ?? this.llm;
    const I = this.I ?? this.Integration ?? this.integration;
    const A = this.A ?? this.Agent ?? this.agent ?? { name: this.constructor.name };
    const T = this.T ?? this.Tools ?? this.tools ?? [];
    const E = this.E ?? this.Environment ?? this.environment ?? {};

    return AUM.parse({ L, I, A, T, E });
  }
}

let packageResolutionRegistered = false;

/**
 * Ensures dynamically loaded external `.ts`/`.js` agent files can always resolve
 * `@openliate/liate` and `openliate` — even inside compiled standalone `liate.exe`
 * (`bun build --compile`) or zero-install CLI directories without `node_modules`.
 */
export async function ensureLiatePackageResolution(): Promise<void> {
  if (packageResolutionRegistered) return;
  packageResolutionRegistered = true;

  if (typeof Bun !== "undefined" && typeof (Bun as any).plugin === "function") {
    const resolveSelf = async () => ({
      exports: await import("@/liate"),
      loader: "object" as const
    });
    try {
      (Bun as any).plugin({
        name: "liate-runtime-self-resolve",
        setup(build: any) {
          if (typeof build.module === "function") {
            build.module("@openliate/liate", resolveSelf);
            build.module("openliate", resolveSelf);
          }
        }
      });
    } catch {
      // Ignore if already registered by another runtime copy
    }
    return;
  }

  const nodeMod: any = await import("node:module");
  const fsSync = await import("node:fs");
  const urlMod = await import("node:url");
  if (typeof nodeMod.registerHooks === "function") {
    const siblingLiateUrl = new URL("./liate.js", import.meta.url);
    if (fsSync.existsSync(urlMod.fileURLToPath(siblingLiateUrl))) {
      nodeMod.registerHooks({
        resolve(specifier: string, context: any, nextResolve: any) {
          if (specifier === "@openliate/liate" || specifier === "openliate") {
            try {
              return nextResolve(specifier, context);
            } catch {
              return { shortCircuit: true, url: siblingLiateUrl.href };
            }
          }
          return nextResolve(specifier, context);
        }
      });
    }
  }
}

/**
 * Cross-bundle LIATE class/instance duck-type detector (works even across compiled CLI vs `node_modules`).
 */
export function isLiateClass(val: any): boolean {
  return (
    typeof val === "function" &&
    (val.prototype instanceof liate ||
      val === liate ||
      (typeof val.prototype?.toModule === "function" && typeof val.prototype?.run === "function"))
  );
}

export function isLiateInstance(val: any): val is liate {
  return Boolean(
    val &&
      typeof val === "object" &&
      (val instanceof liate || (typeof val.toModule === "function" && typeof val.run === "function"))
  );
}

export function instantiateImportedLiate(imported: any, sourcePath: string): liate {
  const { dirname } = require("node:path") as typeof import("node:path");
  const ExportedClass = isLiateClass(imported?.default)
    ? imported.default
    : Object.values(imported || {}).find((val: any) => isLiateClass(val));
  if (ExportedClass && typeof ExportedClass === "function") {
    const inst = new (ExportedClass as any)() as liate;
    (inst as any)._baseDir = dirname(sourcePath);
    return inst;
  }
  if (isLiateInstance(imported?.default)) {
    (imported.default as any)._baseDir = dirname(sourcePath);
    return imported.default;
  }
  throw new Error(`[Liate Error]: No exported 'class extends liate' found in ${sourcePath}`);
}

// Clean alias
export const Liate = liate;

