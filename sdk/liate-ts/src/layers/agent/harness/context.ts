import type { AgentExecutionOptions, AgentTool, SubAgentSpec } from "@/layers/agent/types";
import type { DurableRunStore } from "@/layers/agent/checkpoint/durable";
import type { AgentLogger } from "@/layers/environment/logs";
import type { OrchestrationExecutionContext } from "@/layers/agent/orchestration/step";
import type { PlannerContext } from "@/layers/agent/orchestration/plan";

export interface BuildHarnessContextInput {
  agentName: string;
  agentVersion: string;
  model: string;
  baseTools: AgentTool[];
  logger: AgentLogger;
  durableStore?: DurableRunStore;
  resolveModel: (tag?: string) => string;
  apiKey?: string;
  extraOptions: Record<string, any>;
  subAgents: SubAgentSpec[];
  runDirect: (prompt: string, options?: AgentExecutionOptions) => Promise<any>;
}

export function createOrchestrationContext(
  input: BuildHarnessContextInput
): OrchestrationExecutionContext {
  return {
    agentName: input.agentName,
    agentVersion: input.agentVersion,
    tools: input.baseTools,
    logger: input.logger,
    runAgent: (prompt: string, opts?: AgentExecutionOptions) =>
      input.runDirect(prompt, {
        logger: input.logger,
        ...opts,
        bypassWorkflow: true,
        bypassDAG: true,
        bypassGraph: true,
        bypassPlan: true,
        bypassTeam: true
      }),
    runSubAgent: (name: string, prompt: string, opts?: AgentExecutionOptions) =>
      input.runDirect(prompt, {
        logger: input.logger,
        ...opts,
        subAgent: name,
        bypassWorkflow: true,
        bypassDAG: true,
        bypassGraph: true,
        bypassPlan: true,
        bypassTeam: true
      }),
    durableStore: input.durableStore
  };
}

export function createPlannerContext(input: BuildHarnessContextInput): PlannerContext {
  return {
    ...createOrchestrationContext(input),
    model: input.model,
    resolveModel: input.resolveModel,
    apiKey: input.apiKey,
    extraOptions: input.extraOptions,
    subAgents: input.subAgents
  };
}
