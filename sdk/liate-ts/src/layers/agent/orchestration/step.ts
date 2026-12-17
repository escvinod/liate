import type {
  OrchestrationCondition,
  StepExecutionContext,
  StepExecutorFn,
  StepOutput,
  WorkflowStepSpec
} from "@/core/spec";

export type StepLike = Step | WorkflowStepSpec | StepExecutorFn | string;

/**
 * Layer [A] First-Class OOP Step Primitive.
 * Supports subclassing (`class ValidateStep extends Step { async run(ctx) { ... } }`)
 * as well as static fluent factories (`Step.agent`, `Step.subagent`, `Step.tool`, `Step.parallel`, `Step.branch`, `Step.fn`, `Step.sleep`).
 */
export class Step {
  public id?: string;
  public type: NonNullable<WorkflowStepSpec["type"]>;
  public prompt?: string;
  public subAgent?: string;
  public modelTag?: string;
  public tool?: string;
  public args?: Record<string, unknown>;
  public steps?: WorkflowStepSpec[];
  public cases?: Record<string, WorkflowStepSpec[]>;
  public defaultCase?: WorkflowStepSpec[];
  public condition?: OrchestrationCondition;
  public sleepMs?: number;
  public retries?: number;
  public fn?: StepExecutorFn;

  constructor(spec: WorkflowStepSpec = {}) {
    this.id = spec.id;
    this.type = spec.type || (spec.fn ? "fn" : spec.subAgent ? "subagent" : spec.tool ? "tool" : "agent");
    this.prompt = spec.prompt;
    this.subAgent = spec.subAgent;
    this.modelTag = spec.modelTag;
    this.tool = spec.tool;
    this.args = spec.args;
    this.steps = spec.steps;
    this.cases = spec.cases;
    this.defaultCase = spec.defaultCase;
    this.condition = spec.condition;
    this.sleepMs = spec.sleepMs;
    this.retries = spec.retries;
    this.fn = spec.fn;
  }

  /**
   * Optional override point for OOP subclasses (`class MyStep extends Step`).
   */
  public run?(
    ctx: StepExecutionContext
  ): Promise<StepOutput | string | Record<string, any> | void> | StepOutput | string | Record<string, any> | void;

  public static agent(
    idOrPrompt: string,
    promptOrOpts?: string | { modelTag?: string; retries?: number },
    opts?: { modelTag?: string; retries?: number }
  ): Step {
    if (typeof promptOrOpts === "string") {
      return new Step({
        id: idOrPrompt,
        type: "agent",
        prompt: promptOrOpts,
        modelTag: opts?.modelTag,
        retries: opts?.retries
      });
    }
    return new Step({
      type: "agent",
      prompt: idOrPrompt,
      modelTag: promptOrOpts?.modelTag,
      retries: promptOrOpts?.retries
    });
  }

  public static subagent(
    id: string,
    subAgent: string,
    prompt?: string,
    opts?: { modelTag?: string; retries?: number }
  ): Step {
    return new Step({
      id,
      type: "subagent",
      subAgent,
      prompt,
      modelTag: opts?.modelTag,
      retries: opts?.retries
    });
  }

  public static tool(
    id: string,
    tool: string,
    args?: Record<string, unknown>,
    opts?: { retries?: number }
  ): Step {
    return new Step({
      id,
      type: "tool",
      tool,
      args,
      retries: opts?.retries
    });
  }

  public static parallel(
    idOrSteps: string | StepLike[],
    maybeSteps?: StepLike[],
    opts?: { retries?: number }
  ): Step {
    const hasId = typeof idOrSteps === "string";
    const list = hasId ? (maybeSteps || []) : idOrSteps;
    return new Step({
      id: hasId ? idOrSteps : undefined,
      type: "parallel",
      steps: list.map(normalizeStepSpec),
      retries: opts?.retries
    });
  }

  public static branch(
    id: string,
    condition: OrchestrationCondition,
    cases: Record<string, StepLike[]>,
    defaultCase?: StepLike[]
  ): Step {
    const normalizedCases: Record<string, WorkflowStepSpec[]> = {};
    for (const [k, list] of Object.entries(cases)) {
      normalizedCases[k] = list.map(normalizeStepSpec);
    }
    return new Step({
      id,
      type: "branch",
      condition,
      cases: normalizedCases,
      defaultCase: defaultCase ? defaultCase.map(normalizeStepSpec) : undefined
    });
  }

  public static sleep(idOrMs: string | number, maybeMs?: number): Step {
    if (typeof idOrMs === "number") {
      return new Step({ type: "sleep", sleepMs: idOrMs });
    }
    return new Step({ id: idOrMs, type: "sleep", sleepMs: maybeMs ?? 0 });
  }

  public static fn(
    id: string,
    handler: StepExecutorFn,
    opts?: { retries?: number }
  ): Step {
    return new Step({
      id,
      type: "fn",
      fn: handler,
      retries: opts?.retries
    });
  }

  public static from(input: StepLike, defaultId?: string): Step {
    const spec = normalizeStepSpec(input);
    if (defaultId && !spec.id) spec.id = defaultId;
    return input instanceof Step ? input : new Step(spec);
  }

  public toJSON(): WorkflowStepSpec {
    const hasCustomRun = typeof this.run === "function";
    const resolvedFn = this.fn || (hasCustomRun ? (ctx: StepExecutionContext) => this.run!(ctx) : undefined);
    const resolvedType: NonNullable<WorkflowStepSpec["type"]> = resolvedFn ? "fn" : this.type;

    const spec: WorkflowStepSpec = {
      ...(this.id ? { id: this.id } : {}),
      type: resolvedType,
      ...(this.prompt !== undefined ? { prompt: this.prompt } : {}),
      ...(this.subAgent !== undefined ? { subAgent: this.subAgent } : {}),
      ...(this.modelTag !== undefined ? { modelTag: this.modelTag } : {}),
      ...(this.tool !== undefined ? { tool: this.tool } : {}),
      ...(this.args !== undefined ? { args: this.args } : {}),
      ...(this.steps !== undefined ? { steps: this.steps.map(normalizeStepSpec) } : {}),
      ...(this.cases !== undefined ? { cases: this.cases } : {}),
      ...(this.defaultCase !== undefined ? { defaultCase: this.defaultCase } : {}),
      ...(this.condition !== undefined ? { condition: this.condition } : {}),
      ...(this.sleepMs !== undefined ? { sleepMs: this.sleepMs } : {}),
      ...(this.retries !== undefined ? { retries: this.retries } : {}),
      ...(resolvedFn ? { fn: resolvedFn } : {})
    };
    return spec;
  }
}

/**
 * Normalizes a `Step`, custom function, prompt string, or raw `WorkflowStepSpec` into plain spec form.
 */
export function normalizeStepSpec(input: StepLike): WorkflowStepSpec {
  if (input instanceof Step) {
    return input.toJSON();
  }
  if (typeof input === "function") {
    return { type: "fn", fn: input };
  }
  if (typeof input === "string") {
    return { type: "agent", prompt: input };
  }

  const normalized: WorkflowStepSpec = { ...input };
  if (Array.isArray(input.steps)) {
    normalized.steps = input.steps.map(normalizeStepSpec);
  }
  if (input.cases) {
    const cases: Record<string, WorkflowStepSpec[]> = {};
    for (const [k, list] of Object.entries(input.cases)) {
      cases[k] = (list || []).map(normalizeStepSpec);
    }
    normalized.cases = cases;
  }
  if (Array.isArray(input.defaultCase)) {
    normalized.defaultCase = input.defaultCase.map(normalizeStepSpec);
  }
  return normalized;
}

// Re-export modular template & executor primitives so all existing imports stay intact
export {
  type OrchestrationState,
  lookupStateValue,
  interpolateTemplate,
  resolveArgs,
  evaluateCondition
} from "@/layers/agent/orchestration/template";
export {
  type OrchestrationExecutionContext,
  withRetries,
  executeStepSpec
} from "@/layers/agent/orchestration/executor";
