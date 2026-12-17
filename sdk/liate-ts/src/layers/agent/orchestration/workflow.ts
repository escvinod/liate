import type { WorkflowStepSpec } from "@/core/spec";
import type {
  AgentExecutionOptions,
  AgentRunResult,
  AgentStep
} from "@/layers/agent/types";
import { DurableRunStore, type DurableRunRecord } from "@/layers/agent/checkpoint/durable";
import {
  Step,
  executeStepSpec,
  normalizeStepSpec,
  withRetries,
  type OrchestrationExecutionContext,
  type OrchestrationState,
  type StepLike
} from "@/layers/agent/orchestration/step";
import type { OrchestrationCondition, StepExecutorFn } from "@/core/spec";

export type WorkflowExecutionContext = OrchestrationExecutionContext;

export interface WorkflowRunResult extends AgentRunResult {
  runId?: string;
  stepOutputs: Record<string, { text: string; data?: any }>;
}

/**
 * Layer [A] First-Class OOP Workflow Builder & Declarative Pipeline.
 * Can be instantiated directly (`new Workflow().add(...).then(...)`),
 * subclassed (`class MyWorkflow extends Workflow`), or serialized to `agent.json`.
 */
export class Workflow {
  public steps: WorkflowStepSpec[] = [];

  constructor(initialSteps: StepLike[] = []) {
    for (const s of initialSteps) {
      this.add(s);
    }
  }

  public add(step: StepLike): this {
    this.steps.push(normalizeStepSpec(step));
    return this;
  }

  public step(step: StepLike): this {
    return this.add(step);
  }

  public then(
    idOrStep: string | StepLike,
    handlerOrPrompt?: StepExecutorFn | string,
    opts?: { modelTag?: string; retries?: number }
  ): this {
    if (typeof idOrStep === "string") {
      if (typeof handlerOrPrompt === "function") {
        return this.add(Step.fn(idOrStep, handlerOrPrompt, { retries: opts?.retries }));
      }
      if (typeof handlerOrPrompt === "string") {
        return this.add(Step.agent(idOrStep, handlerOrPrompt, opts));
      }
      return this.add(Step.agent(idOrStep, opts));
    }
    return this.add(idOrStep);
  }

  public agent(id: string, prompt: string, opts?: { modelTag?: string; retries?: number }): this {
    return this.add(Step.agent(id, prompt, opts));
  }

  public subagent(
    id: string,
    subAgent: string,
    prompt?: string,
    opts?: { modelTag?: string; retries?: number }
  ): this {
    return this.add(Step.subagent(id, subAgent, prompt, opts));
  }

  public tool(
    id: string,
    tool: string,
    args?: Record<string, unknown>,
    opts?: { retries?: number }
  ): this {
    return this.add(Step.tool(id, tool, args, opts));
  }

  public fn(id: string, handler: StepExecutorFn, opts?: { retries?: number }): this {
    return this.add(Step.fn(id, handler, opts));
  }

  public parallel(idOrSteps: string | StepLike[], maybeSteps?: StepLike[], opts?: { retries?: number }): this {
    return this.add(Step.parallel(idOrSteps, maybeSteps, opts));
  }

  public branch(
    id: string,
    condition: OrchestrationCondition,
    cases: Record<string, StepLike[]>,
    defaultCase?: StepLike[]
  ): this {
    return this.add(Step.branch(id, condition, cases, defaultCase));
  }

  public sleep(idOrMs: string | number, maybeMs?: number): this {
    return this.add(Step.sleep(idOrMs, maybeMs));
  }

  public static from(input: Workflow | StepLike[] | { steps: StepLike[] }): Workflow {
    if (input instanceof Workflow) return input;
    if (Array.isArray(input)) return new Workflow(input);
    return new Workflow(input?.steps || []);
  }

  public toJSON(): WorkflowStepSpec[] {
    return this.steps.map(normalizeStepSpec);
  }
}

/**
 * Layer [A] Deterministic & Durable Workflow Runner.
 * Composes agent, subagent, tool, fn, parallel, branch, and sleep steps with optional SQLite durability.
 */
export class WorkflowRunner {
  public static async execute(
    stepsInput: Array<WorkflowStepSpec | Step> | Workflow,
    input: string,
    ctx: WorkflowExecutionContext,
    options?: AgentExecutionOptions & {
      durable?: boolean;
      runId?: string;
      onStepOutput?: (stepId: string, out: { text: string; data?: any }) => void;
    }
  ): Promise<WorkflowRunResult> {
    const startTime = Date.now();
    const steps = stepsInput instanceof Workflow
      ? stepsInput.toJSON()
      : stepsInput.map(normalizeStepSpec);

    const isDurable = Boolean(options?.durable || ctx.durableStore);
    const store = isDurable ? (ctx.durableStore || new DurableRunStore()) : undefined;

    let runRecord: DurableRunRecord | undefined;
    const state: OrchestrationState = {
      input,
      prev: input,
      steps: {},
      nodes: {},
      sharedState: {},
      agentSteps: [],
      modelUsed: options?.model || "workflow"
    };

    if (store) {
      if (options?.runId) {
        const existing = await store.getRun(options.runId);
        if (existing) {
          runRecord = await store.updateRunStatus(existing.runId, "running");
          if (existing.input && !state.input) {
            state.input = existing.input;
          }
          if (existing.sharedState && typeof existing.sharedState === "object") {
            Object.assign(state.sharedState, existing.sharedState);
          }
          for (const [stepId, rec] of Object.entries(existing.stepOutputs)) {
            const out = { text: rec.output, data: rec.data };
            state.steps[stepId] = out;
            state.prev = rec.output;
            options?.onStepOutput?.(stepId, out);
            state.agentSteps.push({
              step: state.agentSteps.length + 1,
              thought: `Workflow step '${stepId}' (${rec.type}) [restored]`,
              output: rec.output,
              timestamp: Date.parse(rec.completedAt) || Date.now()
            });
          }
        } else if (options.resumeOnly) {
          throw new Error(`[Liate Durable Error]: Workflow run '${options.runId}' not found in DurableRunStore.`);
        }
      } else if (options?.resumeOnly) {
        throw new Error("[Liate Durable Error]: Cannot resume workflow without a runId.");
      }
      if (!runRecord) {
        runRecord = await store.createRun(ctx.agentName, input, options?.runId);
      }
    } else if (options?.resumeOnly) {
      throw new Error("[Liate Durable Error]: Cannot resume workflow without a durable store.");
    }

    try {
      await this.runSequence(steps, state, ctx, options, store, runRecord?.runId, "");

      if (store && runRecord) {
        await store.updateRunStatus(runRecord.runId, "completed", {
          finalOutput: state.prev,
          sharedState: { ...state.sharedState }
        });
      }

      return {
        text: state.prev,
        steps: state.agentSteps,
        totalSteps: state.agentSteps.length,
        model: state.modelUsed,
        agentVersion: ctx.agentVersion,
        durationMs: Date.now() - startTime,
        finishReason: "stop",
        runId: runRecord?.runId,
        stepOutputs: state.steps
      };
    } catch (err: any) {
      if (store && runRecord) {
        await store.updateRunStatus(runRecord.runId, "failed", {
          error: err?.message || String(err),
          sharedState: { ...state.sharedState }
        });
      }
      throw err;
    }
  }

  private static async runSequence(
    steps: WorkflowStepSpec[],
    state: OrchestrationState,
    ctx: WorkflowExecutionContext,
    options: (AgentExecutionOptions & { onStepOutput?: (stepId: string, out: { text: string; data?: any }) => void }) | undefined,
    store: DurableRunStore | undefined,
    runId: string | undefined,
    prefix: string
  ): Promise<void> {
    const runNested = (nested: WorkflowStepSpec[], s: OrchestrationState, nestedPrefix: string) =>
      this.runSequence(nested, s, ctx, options, store, runId, nestedPrefix);

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const stepId = step.id || `${prefix}step_${i}`;
      const stepType =
        step.type || (step.fn ? "fn" : step.subAgent ? "subagent" : step.tool ? "tool" : "agent");

      // Idempotent replay: skip already checkpointed steps on durable resume
      if (state.steps[stepId]) {
        state.prev = state.steps[stepId].text;
        options?.onStepOutput?.(stepId, state.steps[stepId]);
        continue;
      }

      const retries = Math.max(0, step.retries ?? 0);
      const result = await withRetries(retries, () =>
        executeStepSpec(step, stepId, state, ctx, options, runNested)
      );

      state.steps[stepId] = result;
      state.prev = result.text;
      options?.onStepOutput?.(stepId, result);

      const agentStep: AgentStep = {
        step: state.agentSteps.length + 1,
        thought: `Workflow step '${stepId}' (${stepType})`,
        output: result.text,
        timestamp: Date.now()
      };
      state.agentSteps.push(agentStep);
      options?.onStep?.(agentStep);

      if (store && runId) {
        await store.saveStepResult(
          runId,
          i,
          {
            stepId,
            type: stepType,
            output: result.text,
            data: result.data,
            completedAt: new Date().toISOString()
          },
          { ...state.sharedState }
        );
      }
    }
  }
}
