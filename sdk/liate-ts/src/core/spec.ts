/**
 * Liate — Runtime for Object-Oriented Agents.
 * Build Once, Run Anywhere — C++23 + Rust Core · A Class is an Agent · L·I·A·T·E.
 * 
 * The 5 Layers:
 * L[LM]         — Large Language Models & Reasoning
 * I[ntegration] — Session Memory, Knowledge Context & State
 * A[gent]       — Identity, Name, Intent & Autonomous ReAct Loop
 * T[ools]       — Tools of MCP Server V2 (Stdio & Remote HTTP/SSE)
 * E[nvironment] — Environment Variables, Secrets & Sandbox Configuration
 */

/**
 * [L] LLM Layer
 * Language Models: Sarvam AI, Ollama, OpenRouter, Groq, Neon, Deepgram, Gnani & OpenAI-compatible providers.
 *
 * Supports 3 forms:
 * 1. Single model string:   L: "sarvam/sarvam-m"
 * 2. Single model object:   L: { provider: "ollama", model: "gemma4:e2b" }
 * 3. Named multi-model map: L: { default: "sarvam/sarvam-m", fast: "ollama/gemma4:e2b", reason: "openrouter/..." }
 *    — Agent selects the right model by tag: run(prompt, { modelTag: "fast" })
 */
export type SingleModelConfig = 
  | string
  | {
      provider?: string;
      model: string;
      baseUrl?: string;
      apiKey?: string;
      temperature?: number;
      maxTokens?: number;
    };

/** Named multi-model map — developer declares their own tags (fast, reason, voice, …) */
export type MultiModelMap = Record<string, SingleModelConfig>;

export type LayerL = SingleModelConfig | MultiModelMap;

export type ModelConfig = LayerL;

/** Utility: returns true if LayerL is a named multi-model map */
export function isMultiModelMap(L: LayerL): L is MultiModelMap {
  if (!L || typeof L !== "object") return false;
  // A SingleModelConfig object must have a "model" key; a MultiModelMap doesn't
  return !("model" in (L as object));
}

/** Resolves a model tag from a MultiModelMap (falls back to "default" or first entry) */
export function resolveModelTag(L: MultiModelMap, tag?: string): SingleModelConfig {
  if (tag && tag in L) return L[tag];
  if ("default" in L) return L["default"];
  const first = Object.values(L)[0];
  if (!first) throw new Error("[Liate Error]: MultiModelMap has no model entries in Layer [L].");
  return first;
}

/**
 * [I] Integration Layer
 * Memory, Knowledge Context, and Persistence.
 */
export interface LayerI {
  knowledge?: string | string[] | Record<string, unknown>;
  context?: string | Record<string, unknown>;
  memory?: string;
  state?: Record<string, unknown>;
  agentId?: string;
  email?: string;
  [key: string]: unknown;
}

/**
 * Sub-agent specification declared under Layer [A].subAgents.
 * Never duplicates Layer [L] — uses optional modelTag to select from the parent's Layer [L].
 */
export interface SubAgentSpec {
  name: string;
  intent?: string;
  modelTag?: string;
  maxSteps?: number;
  skills?: string[];
  a2aUrl?: string;
}

export interface ScheduleSpec {
  id?: string;
  cron: string;
  prompt?: string;
  timezone?: string;
  enabled?: boolean;
  maxConcurrentRuns?: number;
  timeoutMs?: number;
}

export interface StepOutput {
  text: string;
  data?: any;
  state?: Record<string, unknown>;
}

export interface StepExecutionContext {
  input: string;
  prev: string;
  steps: Record<string, { text: string; data?: any }>;
  nodes: Record<string, { text: string; data?: any }>;
  state: Record<string, any>;
  agentName: string;
  callTool: (toolName: string, args?: Record<string, any>) => Promise<any>;
  runAgent: (prompt: string, options?: Record<string, any>) => Promise<any>;
  runSubAgent: (name: string, prompt: string, options?: Record<string, any>) => Promise<any>;
}

export type StepExecutorFn = (
  ctx: StepExecutionContext
) => Promise<StepOutput | string | Record<string, any> | void> | StepOutput | string | Record<string, any> | void;

export type OrchestrationCondition =
  | string
  | ((ctx: {
      input: string;
      prev: string;
      steps: Record<string, any>;
      nodes: Record<string, any>;
      state: Record<string, any>;
    }) => string | boolean | Promise<string | boolean>);

export interface WorkflowStepSpec {
  id?: string;
  type?: "agent" | "subagent" | "tool" | "parallel" | "branch" | "sleep" | "fn";
  prompt?: string;
  subAgent?: string;
  modelTag?: string;
  tool?: string;
  args?: Record<string, unknown>;
  steps?: WorkflowStepSpec[];
  cases?: Record<string, WorkflowStepSpec[]>;
  defaultCase?: WorkflowStepSpec[];
  condition?: OrchestrationCondition;
  sleepMs?: number;
  retries?: number;
  fn?: StepExecutorFn;
}

export interface GraphNodeSpec extends WorkflowStepSpec {
  id: string;
}

export interface GraphEdgeSpec {
  from: string;
  to?: string;
  condition?: OrchestrationCondition;
  routes?: Record<string, string>;
  defaultTarget?: string;
}

export interface GraphSpec {
  entry: string;
  maxIterations?: number;
  nodes: Record<string, WorkflowStepSpec | StepExecutorFn | string>;
  edges: GraphEdgeSpec[];
}

export interface DAGNodeSpec extends WorkflowStepSpec {
  id: string;
  dependsOn?: string[];
  when?: OrchestrationCondition;
}

export interface DAGEdgeSpec {
  from: string;
  to: string;
}

export interface DAGSpec {
  nodes: Record<string, DAGNodeSpec | WorkflowStepSpec | StepExecutorFn | string>;
  edges?: DAGEdgeSpec[];
  maxConcurrency?: number;
}

export interface PlanConfig {
  enabled?: boolean;
  modelTag?: string;
  maxPlanSteps?: number;
  replanOnFailure?: boolean;
  maxReplans?: number;
  requireApproval?: boolean;
}

export interface PlanSpec {
  goal: string;
  steps: WorkflowStepSpec[];
  config?: PlanConfig;
}

export interface FrameworkConfig {
  type?: string;
  /** JS/TS/Python file or npm package exporting the external agent */
  module?: string;
  /** Alias for module (commonly used for Python files like crew.py) */
  file?: string;
  /** Named export / attribute on the loaded module (defaults to auto-detection) */
  export?: string;
  /** Alias for export */
  symbol?: string;
  /** Live framework instance (e.g. Mastra Agent, CompiledGraph, ToolLoopAgent) */
  instance?: any;
  /** Custom execution handler for in-process adapters */
  execute?: (input: string, ctx: FrameworkExecutionContext) => Promise<FrameworkOutput | string> | FrameworkOutput | string;
  /** Remote HTTP/webhook endpoint URL for type: 'http' */
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  /** CLI binary / executable for type: 'command' or Python executable override */
  command?: string;
  args?: string[];
  pythonBin?: string;
  cwd?: string;
  timeoutMs?: number;
  /** Arbitrary framework-specific invocation options */
  options?: Record<string, any>;
}

export interface FrameworkExecutionContext {
  agentName: string;
  intent: string;
  model?: string;
  sessionId?: string;
  baseDir?: string;
  context?: any;
  state: Record<string, any>;
  env: Record<string, string>;
  sandbox?: Record<string, any>;
  onToken?: (chunk: string) => void;
  signal?: AbortSignal;
}

export interface FrameworkOutput {
  text: string;
  data?: any;
  steps?: any[];
  toolCalls?: number;
  model?: string;
  raw?: any;
}

export type FrameworkSpec =
  | string
  | FrameworkConfig
  | ((input: string, ctx: FrameworkExecutionContext) => Promise<FrameworkOutput | string> | FrameworkOutput | string);

/**
 * [A] Agent Layer
 * Identity: Name, Intent, Version, maxSteps, framework, subAgents, plan, workflow, dag, graph, schedule, durable.
 */
export interface LayerA {
  name: string;
  intent?: string;
  version?: string;
  minLiateVersion?: string;
  system?: string;
  maxSteps?: number;
  framework?: FrameworkSpec;
  skills?: string[];
  subAgents?: SubAgentSpec[];
  requireApproval?: boolean | string[];
  outputSchema?: unknown;
  durable?: boolean | string;
  plan?: boolean | PlanConfig | PlanSpec | { toJSON(): PlanConfig | PlanSpec };
  workflow?: Array<WorkflowStepSpec | { toJSON(): WorkflowStepSpec }> | { toJSON(): WorkflowStepSpec[] };
  dag?: DAGSpec | { toJSON(): DAGSpec };
  graph?: GraphSpec | { toJSON(): GraphSpec };
  team?: Record<string, unknown> | { toJSON(): Record<string, unknown> };
  schedule?: string | ScheduleSpec | ScheduleSpec[];
  logs?: boolean | string | Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * [T] Tools Layer
 * Tools of MCP Server V2 (Local Stdio & Remote HTTP/SSE), Custom Handlers.
 */
export interface ToolDefinition {
  name?: string;
  description?: string;
  command?: string;
  args?: string[];
  url?: string;
  tools?: string[];
  parameters?: Record<string, unknown>;
  execute?: (args: Record<string, unknown>) => Promise<unknown> | unknown;
  [key: string]: unknown;
}

export type LayerT =
  | Array<string | ToolDefinition>
  | Record<string, ToolDefinition | string | Record<string, unknown>>;

/**
 * [E] Environment Layer
 * Configuration, API keys, and environment variables (.env).
 */
export type LayerE = Record<string, unknown>;

/**
 * The 5 Layers Agent Specification (AgentSpec / AgentModule)
 * Supports authoring across 3 casing conventions:
 * 1. Canonical Lowercase (default): llm · integration · agent · tools · environment
 * 2. 1-Letter Shorthand: L · I · A · T · E
 * 3. TitleCase Aliases: LLM · Integration · Agent · Tools · Environment
 */
export interface AgentSpec {
  L?: LayerL;
  I?: LayerI;
  A: LayerA | string;
  T?: LayerT;
  E?: LayerE;

  // Full-name aliases
  LLM?: LayerL;
  llm?: LayerL;

  Integration?: LayerI;
  integration?: LayerI;

  Agent?: LayerA | string;
  agent?: LayerA | string;

  Tools?: LayerT;
  tools?: LayerT;

  Environment?: LayerE;
  environment?: LayerE;
}

export const AGENT_SPEC_FILES = ["liate.json", "agent.json"] as const;
export const AGENT_ENTRY_FILES = ["liate.json", "agent.ts", "agent.json", "agent.cpp", "agent.js"] as const;

export type AgentModule = AgentSpec;
