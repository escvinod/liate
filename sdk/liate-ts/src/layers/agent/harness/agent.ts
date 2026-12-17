import { ReActLoop } from "@/layers/agent/loop/react";
import { SkillResolver } from "@/layers/agent/skills/resolver";
import { SubAgentRunner } from "@/layers/agent/orchestration/subagent";
import { WorkflowRunner, type WorkflowRunResult } from "@/layers/agent/orchestration/workflow";
import { DAGRunner, type DAGRunResult } from "@/layers/agent/orchestration/dag";
import { GraphRunner, type GraphRunResult } from "@/layers/agent/orchestration/graph";
import {
  MultiAgent,
  MultiAgentRunner,
  type MultiAgentRunOptions
} from "@/layers/agent/orchestration/multi-agent";
import {
  Plan,
  PlannerRunner,
  PLAN_APPROVAL_TOOL,
  PLAN_CHECKPOINT_MARKER,
  normalizePlanConfig,
  type PlanRunResult
} from "@/layers/agent/orchestration/plan";
import { DurableRunStore } from "@/layers/agent/checkpoint/durable";
import {
  CheckpointStore,
  defaultCheckpointStore,
  resolveCheckpointDir,
  type ApprovalDecision
} from "@/layers/agent/checkpoint/store";
import type { DAGSpec, FrameworkSpec, GraphSpec, PlanConfig, PlanSpec, ScheduleSpec, WorkflowStepSpec } from "@/core/spec";
import { FrameworkRunner, normalizeFrameworkConfig } from "@/layers/agent/framework";
import { StructuredOutputResolver } from "@/layers/agent/schema/structured";
import type {
  AgentTool,
  AgentContext,
  AgentRunResult,
  AgentExecutionOptions,
  AgentConfig,
  MultiAgentResult,
  MultiAgentSpec,
  SubAgentSpec
} from "@/layers/agent/types";
import type { MemoryProvider } from "@/layers/integration/types";
import { Session } from "@/layers/integration/memory/session";
import { ContextManager } from "@/layers/integration/context/context";
import { LLMRouter } from "@/layers/llm/model";
import { normalizeModelConfig } from "@/layers/llm/normalize";
import { getProvider } from "@/layers/llm/providers/registry";
import { resolveProviderApiKey } from "@/layers/llm/providers/openai-compat";
import { isMultiModelMap, resolveModelTag } from "@/core/spec";
import { createOrchestrationContext, createPlannerContext, type BuildHarnessContextInput } from "@/layers/agent/harness/context";
import type { SandboxConfig } from "@/layers/environment/types";
import {
  AgentLogger,
  defaultAgentLogger,
  type AgentLogEntry,
  type LogQueryFilter
} from "@/layers/environment/logs";

export interface AgentOptions extends AgentConfig {
  memory?: MemoryProvider | string;
  apiKey?: string;
  /** Raw LayerL value — string | object | MultiModelMap */
  layerL?: any;
}

/**
 * Layer [A] Agent Harness
 * The execution engine running the agent's autonomous ReAct loop.
 *
 * Supports:
 *   - Multi-Model Layer [L] via modelTag
 *   - Dynamic skills injection
 *   - Agent version traceability via AgentRunResult.agentVersion
 */
export class Agent {
  public readonly name: string;
  public readonly version: string;
  public readonly intent: string;
  public readonly model: string;
  public readonly maxSteps: number;
  public readonly skills: string[];
  private memory: MemoryProvider;
  private tools: Map<string, AgentTool> = new Map();
  private apiKey?: string;
  private extraOptions: Record<string, any>;
  /** Raw LayerL — string | object | MultiModelMap */
  private layerL: any;
  /** Named sub-agents declared under Layer [A].subAgents */
  private subAgents: Map<string, SubAgentSpec> = new Map();
  /** Layer [I].context carried into runtime AgentContext */
  private baseContext?: string | Record<string, any>;
  private requireApproval?: boolean | string[];
  private outputSchema?: any;
  private durable?: boolean | string;
  private planConfig?: PlanConfig;
  private explicitPlan?: PlanSpec;
  private workflow?: WorkflowStepSpec[];
  private dag?: DAGSpec;
  private graph?: GraphSpec;
  private team?: MultiAgent | MultiAgentSpec;
  private framework?: FrameworkSpec;
  private baseDir?: string;
  private schedule?: string | ScheduleSpec | ScheduleSpec[];
  private durableStore?: DurableRunStore;
  private checkpointStore?: CheckpointStore;
  private logger: AgentLogger;
  private sandbox?: Partial<SandboxConfig>;
  private env: Record<string, string>;

  constructor(options: AgentOptions = { name: "agent" }) {
    const rawL = options.layerL ?? options.model;
    if (!rawL && !options.framework) {
      throw new Error("[Liate Error]: Missing required Layer [L] model in Agent constructor. OpenLiate never hardcodes silent model defaults.");
    }

    this.layerL = rawL;
    this.name = options.name || "agent";
    this.version = options.version || "0.0.1";
    this.intent = options.intent || "Autonomous AI Agent";
    this.maxSteps = options.maxSteps ?? 10;
    this.skills = options.skills || [];
    this.apiKey = options.apiKey;
    this.env = options.env || {};
    const {
      layerL: _layerL,
      modelTag: _modelTag,
      name: _name,
      version: _version,
      intent: _intent,
      memory: _memory,
      tools: _tools,
      skills: _skills,
      maxSteps: _maxSteps,
      subAgents: _subAgents,
      context: _context,
      requireApproval: _requireApproval,
      outputSchema: _outputSchema,
      durable: _durable,
      plan: _plan,
      workflow: _workflow,
      dag: _dag,
      graph: _graph,
      team: _team,
      framework: _framework,
      baseDir: _baseDir,
      schedule: _schedule,
      logs: _logs,
      logger: _logger,
      logSecrets: _logSecrets,
      env: _env,
      sandbox: _sandbox,
      ...restOptions
    } = options as any;
    this.extraOptions = restOptions;
    this.baseContext = options.context;
    this.requireApproval = options.requireApproval;
    this.outputSchema = options.outputSchema;
    this.durable = options.durable;
    this.planConfig = normalizePlanConfig(options.plan);
    if (options.plan && typeof options.plan === "object" && Array.isArray((options.plan as any).steps)) {
      this.explicitPlan = Plan.from(options.plan as PlanSpec).toJSON();
    }
    this.workflow = Array.isArray(options.workflow)
      ? options.workflow
      : (options.workflow && typeof (options.workflow as any).toJSON === "function" ? (options.workflow as any).toJSON() : undefined);
    this.dag = options.dag && typeof (options.dag as any).toJSON === "function"
      ? (options.dag as any).toJSON()
      : options.dag;
    this.graph = options.graph && typeof (options.graph as any).toJSON === "function"
      ? (options.graph as any).toJSON()
      : options.graph;
    this.team = options.team as MultiAgent | MultiAgentSpec | undefined;
    this.framework = options.framework;
    this.baseDir = options.baseDir;
    this.schedule = options.schedule;
    this.sandbox = options.sandbox;
    if (this.durable) {
      this.durableStore = new DurableRunStore(this.durable);
    }

    // Resolve the "default" model string for display / single-model paths
    if (!rawL && options.framework) {
      const fwCfg = normalizeFrameworkConfig(options.framework);
      this.model = `framework:${fwCfg.type || "custom"}`;
    } else if (isMultiModelMap(rawL)) {
      const resolved = resolveModelTag(rawL);
      this.model = typeof resolved === "string"
        ? resolved
        : `${(resolved as any).provider ?? ""}/${(resolved as any).model}`.replace(/^\//, "");
    } else {
      this.model = typeof rawL === "string"
        ? rawL
        : `${(rawL as any).provider ?? ""}/${(rawL as any).model}`.replace(/^\//, "");
    }

    // Resolve Layer [I] Session Memory
    if (!options.memory) {
      this.memory = new Session("ephemeral");
    } else if (typeof options.memory === "string") {
      this.memory = new Session(options.memory);
    } else {
      this.memory = options.memory;
    }

    if (options.tools) {
      for (const t of options.tools) {
        this.tools.set(t.name, t);
      }
    }

    if (options.subAgents) {
      for (const sa of options.subAgents) {
        this.subAgents.set(sa.name, sa);
      }
    }

    if (options.logger) {
      this.logger = options.logger;
    } else if (options.logs !== undefined) {
      this.logger = new AgentLogger(options.logs, options.logSecrets || []);
    } else {
      this.logger = defaultAgentLogger;
    }
    if (options.logSecrets && options.logSecrets.length > 0) {
      this.logger.registerSecrets(options.logSecrets);
    }
    if (options.apiKey) {
      this.logger.registerSecrets([options.apiKey]);
    }
  }

  /**
   * Registers a tool dynamically
   */
  public addTool(tool: AgentTool): this {
    this.tools.set(tool.name, tool);
    return this;
  }

  /**
   * Resolves HITL CheckpointStore: explicit option > disk directory tied to Layer [A].durable > default memory store.
   */
  private resolveCheckpointStore(options?: AgentExecutionOptions): CheckpointStore {
    if (options?.checkpointStore) {
      return options.checkpointStore as CheckpointStore;
    }
    if (typeof this.durable === "string" && this.durable.trim().replace(/^sqlite:\/\//, "") === ":memory:") {
      if (!this.checkpointStore) {
        this.checkpointStore = new CheckpointStore();
      }
      return this.checkpointStore;
    }
    const dir = resolveCheckpointDir(this.durable);
    if (dir) {
      if (!this.checkpointStore) {
        this.checkpointStore = new CheckpointStore(dir);
      }
      return this.checkpointStore;
    }
    return defaultCheckpointStore;
  }

  /**
   * Resolves the active model string for this run.
   * If layerL is a MultiModelMap and modelTag is set, picks that tag.
   */
  private resolveModel(modelTag?: string): string {
    if (!this.layerL) return this.model;
    if (isMultiModelMap(this.layerL)) {
      const entry = resolveModelTag(this.layerL, modelTag);
      return typeof entry === "string"
        ? entry
        : `${(entry as any).provider ?? ""}/${(entry as any).model}`.replace(/^\//, "");
    }
    return this.model;
  }

  private resolveApiKey(modelStr: string, modelTag?: string, explicitKey?: string): string | undefined {
    if (explicitKey) return explicitKey;
    if (!modelStr || modelStr.startsWith("framework:")) return undefined;
    if (this.layerL && isMultiModelMap(this.layerL)) {
      const entry = resolveModelTag(this.layerL, modelTag);
      if (entry && typeof entry === "object" && (entry as any).apiKey) {
        return (entry as any).apiKey;
      }
    }
    if (this.apiKey) return this.apiKey;
    if (Object.keys(this.env).length === 0) return undefined;
    try {
      const normalized = normalizeModelConfig(modelStr);
      const providerDef = getProvider(normalized.provider);
      return resolveProviderApiKey(providerDef ?? normalized.provider, undefined, this.env);
    } catch {
      return undefined;
    }
  }

  /**
   * Executes the agent on a user prompt via the autonomous ReAct reasoning loop.
   * options.modelTag — select a named model from a MultiModelMap L
   */
  public async run(
    prompt: string,
    options?: AgentExecutionOptions
  ): Promise<AgentRunResult> {
    const baseTools = [
      ...Array.from(this.tools.values()),
      ...(options?.tools || [])
    ];

    const subExecCtx = {
      parentName: this.name,
      parentIntent: this.intent,
      parentVersion: this.version,
      defaultMaxSteps: this.maxSteps,
      tools: baseTools,
      resolveModel: (tag?: string) => this.resolveModel(tag),
      apiKey: this.resolveApiKey(this.resolveModel(options?.modelTag), options?.modelTag, options?.apiKey),
      extraOptions: this.extraOptions
    };

    const activeLogger = this.resolveLogger(options);

    if (options?.subAgent) {
      const spec = this.subAgents.get(options.subAgent);
      if (!spec) {
        const available = Array.from(this.subAgents.keys()).join(", ");
        throw new Error(
          `[Liate Error]: Sub-agent '${options.subAgent}' not found under Layer [A].subAgents. Available: ${available || "none"}`
        );
      }
      return this.runWithAudit(
        "subagent",
        { subAgent: options.subAgent, a2aUrl: spec.a2aUrl },
        (res) => ({ subAgent: options.subAgent, finishReason: res.finishReason, totalSteps: res.totalSteps }),
        () => SubAgentRunner.execute(spec, prompt, subExecCtx, { ...options, logger: activeLogger }),
        options
      );
    }

    if (this.dag && !options?.bypassDAG) {
      return this.runDAG(prompt, options);
    }

    if (this.graph && !options?.bypassGraph) {
      return this.runGraph(prompt, options);
    }

    if (this.team && !options?.bypassTeam) {
      return this.runTeam(prompt, options);
    }

    if (this.workflow && this.workflow.length > 0 && !options?.bypassWorkflow) {
      return this.runWorkflow(prompt, options);
    }

    if (this.planConfig?.enabled && !options?.bypassPlan) {
      const store = this.resolveCheckpointStore(options);
      const planOpts = { ...options, checkpointStore: store, logger: activeLogger };
      if (this.explicitPlan) {
        return this.executePlan({ ...this.explicitPlan, goal: prompt || this.explicitPlan.goal }, planOpts);
      }
      return this.runWithAudit(
        "plan",
        { mode: "auto", goalPreview: prompt.slice(0, 200) },
        (res) => ({ finishReason: res.finishReason, totalSteps: res.totalSteps }),
        () => PlannerRunner.planAndExecute(prompt, this.buildPlannerContext(planOpts), this.planConfig, planOpts),
        planOpts
      );
    }

    if (this.framework && !options?.bypassFramework) {
      return this.runFramework(prompt, options);
    }

    const skillSlugs = [...new Set([...this.skills, ...(options?.skills || [])])];
    const resolvedSkills = skillSlugs.length > 0 ? await SkillResolver.resolveAll(skillSlugs) : [];
    const skillPromptBlock = SkillResolver.formatSystemPrompt(resolvedSkills);

    const mergedContext = ContextManager.merge(this.baseContext, options?.context);
    const contextPromptBlock = ContextManager.format(mergedContext);

    const mergedSandbox = this.sandbox || options?.sandbox
      ? { ...(this.sandbox || {}), ...(options?.sandbox || {}) }
      : undefined;

    const context: AgentContext = {
      agentName: this.name,
      intent: this.intent + contextPromptBlock + skillPromptBlock,
      sessionId: this.memory.sessionId,
      state: {
        skills: resolvedSkills.map((s) => s.slug),
        version: this.version,
        ...(mergedContext !== undefined ? { context: mergedContext } : {})
      },
      ...(mergedSandbox ? { sandbox: mergedSandbox } : {})
    };

    const subAgentTools = this.subAgents.size > 0
      ? SubAgentRunner.buildTools(Array.from(this.subAgents.values()), subExecCtx)
      : [];

    const combinedTools = [...baseTools, ...subAgentTools];

    const activeModel = options?.model || this.resolveModel(options?.modelTag);
    const resolvedKey = this.resolveApiKey(activeModel, options?.modelTag, options?.apiKey);

    const result = await this.runWithAudit(
      "agent",
      {
        model: activeModel,
        maxSteps: options?.maxSteps ?? this.maxSteps,
        toolCount: combinedTools.length,
        skills: resolvedSkills.map((s) => s.slug),
        promptPreview: prompt.slice(0, 200)
      },
      (res) => ({
        model: res.model,
        finishReason: res.finishReason,
        totalSteps: res.totalSteps,
        ...(res.checkpointId ? { checkpointId: res.checkpointId } : {})
      }),
      () =>
        ReActLoop.execute(
          prompt,
          LLMRouter,
          this.memory,
          combinedTools,
          context,
          {
            ...this.extraOptions,
            model: activeModel,
            maxSteps: options?.maxSteps ?? this.maxSteps,
            temperature: options?.temperature,
            requireApproval: options?.requireApproval ?? this.requireApproval,
            outputSchema: options?.outputSchema ?? this.outputSchema,
            systemPrompt: options?.systemPrompt
              ? options.systemPrompt + contextPromptBlock + skillPromptBlock
              : undefined,
            ...(options as any),
            apiKey: resolvedKey,
            logger: activeLogger,
            checkpointStore: this.resolveCheckpointStore(options)
          }
        ),
      options,
      { model: activeModel }
    );

    return {
      ...result,
      agentVersion: this.version
    };
  }

  /**
   * Resumes a paused HITL checkpoint after human approval or rejection.
   */
  public async resume(
    checkpointId: string,
    decision: ApprovalDecision,
    options?: AgentExecutionOptions
  ): Promise<AgentRunResult> {
    const activeLogger = this.resolveLogger(options);
    activeLogger.info(this.name, "hitl.resume", {
      checkpointId,
      approved: decision.approved,
      ...(decision.reason ? { reason: decision.reason } : {})
    }, { runId: options?.runId, sessionId: this.memory.sessionId });

    const store = this.resolveCheckpointStore(options);
    const saved = store.get(checkpointId);

    if (
      saved &&
      saved.systemInstruction === PLAN_CHECKPOINT_MARKER &&
      saved.pendingToolCalls?.[0]?.name === PLAN_APPROVAL_TOOL
    ) {
      if (saved.status !== "paused") {
        throw new Error(`[Liate HITL]: Plan checkpoint '${checkpointId}' is already '${saved.status}'.`);
      }
      if (!decision.approved) {
        store.save({ ...saved, status: "rejected" });
        return {
          text: decision.reason || "Plan execution rejected by reviewer.",
          steps: [],
          totalSteps: 0,
          model: saved.model,
          agentVersion: this.version,
          durationMs: 0,
          finishReason: "stop"
        };
      }

      const rawArgs = saved.pendingToolCalls[0].arguments || {};
      const updatedPlan = decision.updatedArgs?.plan || decision.updatedArgs?.[PLAN_APPROVAL_TOOL];
      const nextPlan: PlanSpec = {
        goal: updatedPlan?.goal ?? rawArgs.goal ?? "",
        steps: updatedPlan?.steps ?? rawArgs.steps ?? [],
        config: this.planConfig
      };
      store.save({ ...saved, status: "completed" });
      return this.executePlan(nextPlan, { ...options, checkpointStore: store, planApproved: true } as any);
    }

    const baseTools = [
      ...Array.from(this.tools.values()),
      ...(options?.tools || [])
    ];
    const context: AgentContext = {
      agentName: this.name,
      intent: this.intent,
      sessionId: this.memory.sessionId,
      state: { version: this.version }
    };
    const activeModel = options?.model || this.resolveModel(options?.modelTag);

    const result = await ReActLoop.resume(
      checkpointId,
      decision,
      LLMRouter,
      this.memory,
      baseTools,
      context,
      {
        ...this.extraOptions,
        model: activeModel,
        maxSteps: options?.maxSteps ?? this.maxSteps,
        requireApproval: options?.requireApproval ?? this.requireApproval,
        outputSchema: options?.outputSchema ?? this.outputSchema,
        ...(options as any),
        apiKey: this.resolveApiKey(activeModel, options?.modelTag, options?.apiKey),
        logger: activeLogger,
        checkpointStore: store
      }
    );

    return {
      ...result,
      agentVersion: this.version
    };
  }

  /**
   * Lists the tags available in a MultiModelMap Layer [L].
   * Returns [] when L is a single model.
   */
  public getModelTags(): string[] {
    if (isMultiModelMap(this.layerL)) {
      return Object.keys(this.layerL);
    }
    return [];
  }

  public getSubAgents(): string[] {
    return Array.from(this.subAgents.keys());
  }

  public getSchedule(): string | ScheduleSpec | ScheduleSpec[] | undefined {
    return this.schedule;
  }

  public getDurableStore(): DurableRunStore | undefined {
    return this.durableStore;
  }

  public getCheckpointStore(options?: AgentExecutionOptions): CheckpointStore {
    return this.resolveCheckpointStore(options);
  }

  public getLogger(): AgentLogger {
    return this.logger;
  }

  public getLogs(filter: LogQueryFilter = {}): AgentLogEntry[] {
    return this.logger.query({
      agentName: this.name,
      ...filter
    });
  }

  public getWorkflowSpec(): WorkflowStepSpec[] | undefined {
    return this.workflow;
  }

  public getDAGSpec(): DAGSpec | undefined {
    return this.dag;
  }

  public getGraphSpec(): GraphSpec | undefined {
    return this.graph;
  }

  public getFrameworkSpec(): FrameworkSpec | undefined {
    return this.framework;
  }

  public getTeamSpec(): MultiAgentSpec | undefined {
    if (!this.team) return undefined;
    return typeof (this.team as any).toJSON === "function"
      ? (this.team as any).toJSON()
      : (this.team as MultiAgentSpec);
  }

  public getPlanConfig(): { config?: PlanConfig; explicitPlan?: PlanSpec } {
    return { config: this.planConfig, explicitPlan: this.explicitPlan };
  }

  private resolveLogger(options?: AgentExecutionOptions): AgentLogger {
    const logger = options?.logger || this.logger;
    if (options?.apiKey) {
      logger.registerSecrets([options.apiKey]);
    }
    return logger;
  }

  private async runWithAudit<T extends { runId?: string; durationMs?: number }>(
    prefix: string,
    startData: Record<string, any>,
    endDataFn: (res: T) => Record<string, any>,
    fn: () => Promise<T>,
    options?: AgentExecutionOptions,
    extraErrorData?: Record<string, any>
  ): Promise<T> {
    const activeLogger = this.resolveLogger(options);
    const start = Date.now();
    const baseMeta = { runId: options?.runId, sessionId: this.memory.sessionId };
    activeLogger.info(this.name, `${prefix}.start`, startData, baseMeta);
    try {
      const res = await fn();
      activeLogger.info(
        this.name,
        `${prefix}.end`,
        endDataFn(res),
        {
          runId: res.runId || options?.runId,
          sessionId: this.memory.sessionId,
          durationMs: res.durationMs ?? (Date.now() - start)
        }
      );
      return res;
    } catch (err: any) {
      activeLogger.error(
        this.name,
        `${prefix}.error`,
        { ...(extraErrorData || {}), error: err },
        { ...baseMeta, durationMs: Date.now() - start, message: err?.message }
      );
      throw err;
    }
  }

  private buildHarnessContextInput(options?: AgentExecutionOptions): BuildHarnessContextInput {
    const baseTools = [
      ...Array.from(this.tools.values()),
      ...(options?.tools || [])
    ];
    const store = options?.durable && !this.durableStore
      ? new DurableRunStore()
      : this.durableStore;
    return {
      agentName: this.name,
      agentVersion: this.version,
      model: this.model,
      baseTools,
      logger: this.resolveLogger(options),
      durableStore: store,
      resolveModel: (tag?: string) => this.resolveModel(tag),
      apiKey: this.resolveApiKey(this.resolveModel(options?.modelTag), options?.modelTag, options?.apiKey),
      extraOptions: this.extraOptions,
      subAgents: Array.from(this.subAgents.values()),
      runDirect: (p: string, opts?: AgentExecutionOptions) => this.run(p, opts)
    };
  }

  private buildOrchestrationContext(options?: AgentExecutionOptions) {
    return createOrchestrationContext(this.buildHarnessContextInput(options));
  }

  private buildPlannerContext(options?: AgentExecutionOptions) {
    return createPlannerContext(this.buildHarnessContextInput(options));
  }

  /**
   * Executes Layer [A].workflow steps sequentially/in parallel with optional SQLite durability.
   */
  public async runWorkflow(
    input: string,
    options?: AgentExecutionOptions,
    stepsOverride?: WorkflowStepSpec[] | { toJSON(): WorkflowStepSpec[] }
  ): Promise<WorkflowRunResult> {
    const steps = stepsOverride || this.workflow;
    if (!steps || (Array.isArray(steps) && steps.length === 0)) {
      throw new Error(`[Liate Workflow Error]: Agent '${this.name}' has no workflow steps defined in Layer [A].workflow.`);
    }
    const durable = Boolean(options?.durable ?? this.durable);
    return this.runWithAudit(
      "workflow",
      {
        runId: options?.runId,
        stepCount: Array.isArray(steps) ? steps.length : undefined,
        durable
      },
      (res) => ({ runId: res.runId, completedSteps: res.steps?.length }),
      () => WorkflowRunner.execute(steps as any, input, this.buildOrchestrationContext(options), { ...options, durable }),
      options
    );
  }

  /**
   * Resumes a durable workflow run from its last persisted step in DurableRunStore.
   */
  public async resumeWorkflow(
    runId: string,
    options?: AgentExecutionOptions
  ): Promise<WorkflowRunResult> {
    return this.runWorkflow("", { ...options, durable: true, runId, resumeOnly: true });
  }

  /**
   * Executes Layer [A].dag (strict acyclic topological parallel waves) with optional SQLite durability.
   */
  public async runDAG(
    input: string,
    options?: AgentExecutionOptions,
    dagOverride?: DAGSpec | { toJSON(): DAGSpec }
  ): Promise<DAGRunResult> {
    const dag = dagOverride || this.dag;
    if (!dag) {
      throw new Error(`[Liate DAG Error]: Agent '${this.name}' has no DAG defined in Layer [A].dag.`);
    }
    const durable = Boolean(options?.durable ?? this.durable);
    return this.runWithAudit(
      "dag",
      { runId: options?.runId, durable },
      (res) => ({
        runId: res.runId,
        waves: res.waves?.length,
        nodeCount: Object.keys(res.nodeOutputs || {}).length,
        skippedCount: res.skippedNodes?.length
      }),
      () => DAGRunner.execute(dag as any, input, this.buildOrchestrationContext(options), { ...options, durable }),
      options
    );
  }

  /**
   * Resumes a durable DAG execution from its last persisted node/wave.
   */
  public async resumeDAG(
    runId: string,
    options?: AgentExecutionOptions
  ): Promise<DAGRunResult> {
    return this.runDAG("", { ...options, durable: true, runId, resumeOnly: true });
  }

  /**
   * Executes Layer [A].graph (directed/cyclic state graph) with optional per-visit durability.
   */
  public async runGraph(
    input: string,
    options?: AgentExecutionOptions,
    graphOverride?: GraphSpec | { toJSON(): GraphSpec }
  ): Promise<GraphRunResult> {
    const graph = graphOverride || this.graph;
    if (!graph) {
      throw new Error(`[Liate Graph Error]: Agent '${this.name}' has no graph defined in Layer [A].graph.`);
    }
    const durable = Boolean(options?.durable ?? this.durable);
    return this.runWithAudit(
      "graph",
      { runId: options?.runId, durable },
      (res) => ({
        runId: res.runId,
        totalSteps: res.totalSteps,
        visitedNodes: res.visitedNodes
      }),
      () => GraphRunner.execute(graph as any, input, this.buildOrchestrationContext(options), { ...options, durable }),
      options
    );
  }

  /**
   * Resumes a durable state graph execution from its last persisted node visit.
   */
  public async resumeGraph(
    runId: string,
    options?: AgentExecutionOptions
  ): Promise<GraphRunResult> {
    return this.runGraph("", { ...options, durable: true, runId, resumeOnly: true });
  }

  /**
   * Executes a multi-agent team orchestration (supervisor, handoff, swarm, broadcast, pipeline).
   */
  public async runTeam(
    input: string,
    options?: MultiAgentRunOptions,
    teamOverride?: MultiAgent | MultiAgentSpec
  ): Promise<MultiAgentResult> {
    const team = teamOverride || this.team;
    if (!team) {
      throw new Error(`[Liate MultiAgent Error]: Agent '${this.name}' has no team defined in Layer [A].team.`);
    }
    const activeLogger = this.resolveLogger(options);
    return MultiAgentRunner.execute(team, input, {
      ...options,
      logger: activeLogger,
      coordinatorAgent: options?.coordinatorAgent || {
        run: (p: string, opts?: AgentExecutionOptions) =>
          this.run(p, { ...opts, logger: activeLogger, bypassTeam: true })
      }
    });
  }

  /**
   * Generates an inspectable Plan of steps from Layer [L] + available Layer [T] tools/subAgents.
   */
  public async plan(
    input: string,
    options?: AgentExecutionOptions
  ): Promise<Plan> {
    return PlannerRunner.generatePlan(
      input,
      this.buildPlannerContext(options),
      this.planConfig,
      options
    );
  }

  /**
   * Executes a generated or explicit Plan (with optional HITL approval & replanning).
   */
  public async executePlan(
    planInput: Plan | PlanSpec,
    options?: AgentExecutionOptions & { planApproved?: boolean }
  ): Promise<PlanRunResult> {
    const store = this.resolveCheckpointStore(options);
    const activeLogger = this.resolveLogger(options);
    const planOpts = {
      ...options,
      checkpointStore: store,
      logger: activeLogger,
      durable: Boolean(options?.durable ?? this.durable)
    };
    return this.runWithAudit(
      "plan.execute",
      { runId: options?.runId, durable: planOpts.durable },
      (res) => ({ finishReason: res.finishReason, totalSteps: res.totalSteps }),
      () => PlannerRunner.executePlan(planInput, this.buildPlannerContext(planOpts), planOpts),
      planOpts
    );
  }

  private async runFramework(
    prompt: string,
    options?: AgentExecutionOptions
  ): Promise<AgentRunResult> {
    const start = Date.now();
    const skillSlugs = [...new Set([...this.skills, ...(options?.skills || [])])];
    const resolvedSkills = skillSlugs.length > 0 ? await SkillResolver.resolveAll(skillSlugs) : [];
    const mergedContext = ContextManager.merge(this.baseContext, options?.context);
    const mergedSandbox = this.sandbox || options?.sandbox
      ? { ...(this.sandbox || {}), ...(options?.sandbox || {}) }
      : undefined;
    const activeModel = options?.model || this.resolveModel(options?.modelTag);
    const fwConfig = normalizeFrameworkConfig(this.framework!);
    let streamedChunk = false;

    return this.runWithAudit(
      "framework",
      {
        framework: fwConfig.type || "auto",
        model: activeModel,
        promptPreview: prompt.slice(0, 200)
      },
      (res) => ({
        framework: fwConfig.type || "auto",
        model: res.model,
        finishReason: res.finishReason,
        totalSteps: res.totalSteps
      }),
      async () => {
        const fwOut = await FrameworkRunner.execute(this.framework!, prompt, {
          agentName: this.name,
          intent: this.intent,
          model: activeModel.startsWith("framework:") ? undefined : activeModel,
          sessionId: this.memory.sessionId,
          baseDir: this.baseDir,
          context: mergedContext,
          state: {
            skills: resolvedSkills.map((s) => s.slug),
            version: this.version,
            ...(mergedContext !== undefined ? { context: mergedContext } : {})
          },
          env: this.env,
          sandbox: mergedSandbox,
          onToken: options?.onToken
            ? (chunk: string) => {
                streamedChunk = true;
                options.onToken?.(chunk);
              }
            : undefined
        });

        let finalText = fwOut.text ?? "";
        let data = fwOut.data;
        const schema = options?.outputSchema ?? this.outputSchema;
        if (schema) {
          const check = StructuredOutputResolver.validate(finalText, schema);
          if (!check.success) {
            throw new Error(`[Liate Framework Structured Output Error]: ${check.error}`);
          }
          data = check.data;
          finalText = check.normalizedText;
        }

        if (options?.onToken && !streamedChunk && finalText) {
          options.onToken(finalText);
        }

        await this.memory.append([
          { role: "user", content: prompt },
          { role: "assistant", content: finalText }
        ]);

        const durationMs = Date.now() - start;
        const steps = Array.isArray(fwOut.steps) && fwOut.steps.length > 0
          ? fwOut.steps
          : [{ step: 1, output: finalText, timestamp: Date.now() }];

        return {
          text: finalText,
          ...(data !== undefined ? { data } : {}),
          steps,
          totalSteps: steps.length,
          model: fwOut.model || activeModel,
          agentVersion: this.version,
          durationMs,
          finishReason: "stop" as const
        };
      },
      options,
      { model: activeModel }
    );
  }

  public getMemory(): MemoryProvider {
    return this.memory;
  }

  public async close(): Promise<void> {
    this.durableStore?.close();
  }
}

// Clean Aliases
export const Harness = Agent;
export const AgentHarness = Agent;
