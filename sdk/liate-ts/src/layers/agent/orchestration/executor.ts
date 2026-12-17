import type {
  StepExecutionContext,
  StepOutput,
  WorkflowStepSpec
} from "@/core/spec";
import type {
  AgentExecutionOptions,
  AgentRunResult,
  AgentTool
} from "@/layers/agent/types";
import type { DurableRunStore } from "@/layers/agent/checkpoint/durable";
import type { AgentLogger } from "@/layers/environment/logs";
import {
  type OrchestrationState,
  evaluateCondition,
  interpolateTemplate,
  resolveArgs
} from "@/layers/agent/orchestration/template";
import { type StepLike, normalizeStepSpec } from "@/layers/agent/orchestration/step";

export interface OrchestrationExecutionContext {
  agentName: string;
  agentVersion: string;
  tools: AgentTool[];
  runAgent: (prompt: string, options?: AgentExecutionOptions) => Promise<AgentRunResult>;
  runSubAgent: (name: string, prompt: string, options?: AgentExecutionOptions) => Promise<AgentRunResult>;
  durableStore?: DurableRunStore;
  logger?: AgentLogger;
}

export async function withRetries<T>(retries: number, fn: () => Promise<T>): Promise<T> {
  let attempt = 0;
  let lastErr: unknown;
  while (attempt <= retries) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === retries) break;
      const delayMs = Math.min(250 * 2 ** attempt, 2000);
      await new Promise((r) => setTimeout(r, delayMs));
      attempt++;
    }
  }
  throw lastErr;
}

function normalizeStepOutput(raw: StepOutput | string | Record<string, any> | void, fallbackText: string): {
  text: string;
  data?: any;
  statePatch?: Record<string, unknown>;
} {
  if (raw === undefined || raw === null) {
    return { text: fallbackText };
  }
  if (typeof raw === "string") {
    return { text: raw };
  }
  if (typeof raw === "object") {
    const hasText = typeof (raw as StepOutput).text === "string";
    const text = hasText ? (raw as StepOutput).text : JSON.stringify(raw);
    const data = "data" in raw ? (raw as StepOutput).data : (hasText ? undefined : raw);
    const statePatch =
      (raw as StepOutput).state && typeof (raw as StepOutput).state === "object"
        ? (raw as StepOutput).state
        : undefined;
    return { text, data, statePatch };
  }
  return { text: String(raw) };
}

function resolveAgentStepPrompt(
  rawPrompt: string | undefined,
  interpolatedPrompt: string,
  state: OrchestrationState
): string {
  if (!rawPrompt) return interpolatedPrompt;
  const hasPriorContextRef = /\{\{\s*(?:prev|steps\.|nodes\.)/.test(rawPrompt);
  const hasPriorResults = Object.keys(state.steps).length > 0 || Object.keys(state.nodes).length > 0;
  if (hasPriorResults && !hasPriorContextRef && state.prev) {
    return `${interpolatedPrompt}\n\n[Previous Step Output]:\n${state.prev}`;
  }
  return interpolatedPrompt;
}

/**
 * Shared step executor reused cleanly across `WorkflowRunner`, `DAGRunner`, `GraphRunner`, and `PlannerRunner`.
 */
export async function executeStepSpec(
  rawStep: StepLike,
  stepId: string,
  state: OrchestrationState,
  ctx: OrchestrationExecutionContext,
  options: AgentExecutionOptions | undefined,
  runNestedSequence?: (
    steps: WorkflowStepSpec[],
    state: OrchestrationState,
    prefix: string
  ) => Promise<void>
): Promise<{ text: string; data?: any }> {
  const step = normalizeStepSpec(rawStep);
  const stepType =
    step.type || (step.fn ? "fn" : step.subAgent ? "subagent" : step.tool ? "tool" : "agent");
  const prompt = step.prompt ? interpolateTemplate(step.prompt, state) : state.prev;

  if (stepType === "fn") {
    if (typeof step.fn !== "function") {
      throw new Error(`[Liate Orchestration Error]: Step '${stepId}' has type 'fn' without an executor function.`);
    }
    const execCtx: StepExecutionContext = {
      input: state.input,
      prev: state.prev,
      steps: state.steps,
      nodes: state.nodes,
      state: state.sharedState,
      agentName: ctx.agentName,
      callTool: async (toolName: string, args: Record<string, any> = {}) => {
        const tool = ctx.tools.find((t) => t.name === toolName);
        if (!tool) {
          throw new Error(`[Liate Workflow Error]: Tool '${toolName}' not found in Layer [T].`);
        }
        return tool.execute(args, {
          agentName: ctx.agentName,
          intent: `Orchestration step ${stepId}`,
          state: state.sharedState
        });
      },
      runAgent: async (p: string, opts?: Record<string, any>) =>
        ctx.runAgent(p, { ...options, ...(opts || {}), bypassWorkflow: true, bypassDAG: true, bypassGraph: true, bypassPlan: true, bypassTeam: true }),
      runSubAgent: async (name: string, p: string, opts?: Record<string, any>) =>
        ctx.runSubAgent(name, p, { ...options, ...(opts || {}), bypassWorkflow: true, bypassDAG: true, bypassGraph: true, bypassPlan: true, bypassTeam: true })
    };
    const out = await step.fn(execCtx);
    const parsed = normalizeStepOutput(out, state.prev);
    if (parsed.statePatch) {
      Object.assign(state.sharedState, parsed.statePatch);
    }
    return { text: parsed.text, data: parsed.data };
  }

  if (stepType === "sleep") {
    const ms = Math.max(0, step.sleepMs ?? 0);
    if (ms > 0) {
      await new Promise((r) => setTimeout(r, ms));
    }
    return { text: state.prev, data: { sleptMs: ms } };
  }

  if (stepType === "tool") {
    if (!step.tool) {
      throw new Error(`[Liate Workflow Error]: Step '${stepId}' has type 'tool' without 'tool' name.`);
    }
    const tool = ctx.tools.find((t) => t.name === step.tool);
    if (!tool) {
      throw new Error(`[Liate Workflow Error]: Tool '${step.tool}' not found in Layer [T].`);
    }
    const resolvedArgs = resolveArgs(step.args, state);
    const activeLogger = options?.logger || ctx.logger;
    const toolStart = Date.now();
    activeLogger?.info(ctx.agentName, "tool.call", {
      stepId,
      tool: step.tool,
      arguments: resolvedArgs
    }, { runId: options?.runId });
    try {
      const raw = await tool.execute(resolvedArgs, {
        agentName: ctx.agentName,
        intent: `Workflow step ${stepId}`,
        state: state.steps
      });
      const text = typeof raw === "string" ? raw : JSON.stringify(raw);
      activeLogger?.info(ctx.agentName, "tool.result", {
        stepId,
        tool: step.tool,
        resultLength: text.length,
        resultPreview: text.slice(0, 500)
      }, { runId: options?.runId, durationMs: Date.now() - toolStart });
      return { text, data: raw };
    } catch (err: any) {
      activeLogger?.error(ctx.agentName, "tool.error", {
        stepId,
        tool: step.tool,
        error: err
      }, { runId: options?.runId, durationMs: Date.now() - toolStart, message: err?.message });
      throw err;
    }
  }

  if (stepType === "subagent") {
    if (!step.subAgent) {
      throw new Error(`[Liate Workflow Error]: Step '${stepId}' has type 'subagent' without 'subAgent'.`);
    }
    const effectivePrompt = resolveAgentStepPrompt(step.prompt, prompt, state);
    const res = await ctx.runSubAgent(step.subAgent, effectivePrompt, {
      ...options,
      modelTag: step.modelTag ?? options?.modelTag,
      bypassWorkflow: true,
      bypassDAG: true,
      bypassGraph: true,
      bypassPlan: true,
      bypassTeam: true
    });
    state.modelUsed = res.model;
    return { text: res.text, data: res.data };
  }

  if (stepType === "parallel") {
    const branches = step.steps || [];
    const basePrev = state.prev;
    const results = await Promise.all(
      branches.map(async (branch, idx) => {
        const branchId = branch.id || `${stepId}_b${idx}`;
        const branchState: OrchestrationState = {
          ...state,
          prev: basePrev
        };
        const res = await withRetries(Math.max(0, branch.retries ?? 0), () =>
          executeStepSpec(branch, branchId, branchState, ctx, options, runNestedSequence)
        );
        if (branchState.modelUsed && branchState.modelUsed !== state.modelUsed) {
          state.modelUsed = branchState.modelUsed;
        }
        return res;
      })
    );
    const combined: Record<string, any> = {};
    branches.forEach((b, idx) => {
      const key = b.id || `branch_${idx}`;
      combined[key] = results[idx].text;
      state.steps[key] = results[idx];
    });
    return { text: JSON.stringify(combined), data: combined };
  }

  if (stepType === "branch") {
    const branchKey = await evaluateCondition(step.condition, state);
    const targetSteps = step.cases?.[branchKey] ?? step.defaultCase ?? [];
    if (targetSteps.length === 0) {
      return { text: state.prev, data: { branch: branchKey } };
    }
    if (!runNestedSequence) {
      let last: { text: string; data?: any } = { text: state.prev };
      for (let i = 0; i < targetSteps.length; i++) {
        const sub = targetSteps[i];
        const subId = sub.id || `${stepId}_${branchKey}_${i}`;
        last = await withRetries(Math.max(0, sub.retries ?? 0), () =>
          executeStepSpec(sub, subId, state, ctx, options)
        );
        state.steps[subId] = last;
        state.prev = last.text;
      }
      return { text: state.prev, data: { branch: branchKey, last: last.data } };
    }
    await runNestedSequence(targetSteps, state, `${stepId}_${branchKey}_`);
    return { text: state.prev, data: { branch: branchKey } };
  }

  const effectivePrompt = resolveAgentStepPrompt(step.prompt, prompt, state);
  const res = await ctx.runAgent(effectivePrompt, {
    ...options,
    modelTag: step.modelTag ?? options?.modelTag,
    bypassWorkflow: true,
    bypassDAG: true,
    bypassGraph: true,
    bypassPlan: true,
    bypassTeam: true
  });
  state.modelUsed = res.model;
  return { text: res.text, data: res.data };
}
