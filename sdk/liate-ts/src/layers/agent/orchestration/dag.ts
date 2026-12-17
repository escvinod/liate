import type {
  DAGEdgeSpec,
  DAGNodeSpec,
  DAGSpec,
  OrchestrationCondition,
  StepExecutorFn,
  WorkflowStepSpec
} from "@/core/spec";
import type {
  AgentExecutionOptions,
  AgentRunResult,
  AgentStep
} from "@/layers/agent/types";
import { DurableRunStore, type DurableRunRecord } from "@/layers/agent/checkpoint/durable";
import {
  Step,
  evaluateCondition,
  executeStepSpec,
  normalizeStepSpec,
  withRetries,
  type OrchestrationExecutionContext,
  type OrchestrationState,
  type StepLike
} from "@/layers/agent/orchestration/step";
import { rustAumValidateDag } from "@/core/rust-bridge";

export interface DAGRunResult extends AgentRunResult {
  runId?: string;
  nodeOutputs: Record<string, { text: string; data?: any }>;
  waves: string[][];
  visitedNodes: string[];
  skippedNodes: string[];
  state: Record<string, any>;
}

export interface ValidatedDAGTopology {
  order: string[];
  waves: string[][];
  parents: Record<string, string[]>;
  children: Record<string, string[]>;
  terminals: string[];
}

function normalizeDAGNode(id: string, raw: DAGNodeSpec | StepLike): DAGNodeSpec {
  const base = normalizeStepSpec(raw as StepLike) as DAGNodeSpec;
  base.id = id;
  if (raw && typeof raw === "object" && !(raw instanceof Step)) {
    if (Array.isArray((raw as DAGNodeSpec).dependsOn)) {
      base.dependsOn = [...new Set((raw as DAGNodeSpec).dependsOn!.map((d) => String(d).trim()).filter(Boolean))];
    }
    if ((raw as DAGNodeSpec).when !== undefined) {
      base.when = (raw as DAGNodeSpec).when;
    }
  }
  return base;
}

/**
 * Validates DAG node references and enforces strict acyclicity via Kahn's topological sort,
 * returning topological order, parallel execution waves, parent/child maps, and terminal sinks.
 */
export function validateDAG(spec: DAGSpec): ValidatedDAGTopology {
  const rawNodes = spec.nodes || {};
  const nodeIds = Object.keys(rawNodes);
  if (nodeIds.length === 0) {
    throw new Error("[Liate DAG Error]: DAG must define at least one node in 'nodes'.");
  }

  const topologyInput = {
    nodes: Object.fromEntries(
      nodeIds.map((id) => {
        const raw = rawNodes[id];
        return [
          id,
          raw && typeof raw === "object" && Array.isArray((raw as DAGNodeSpec).dependsOn)
            ? { dependsOn: (raw as DAGNodeSpec).dependsOn }
            : {}
        ];
      })
    ),
    edges: spec.edges || []
  };
  const rustTopology = rustAumValidateDag(topologyInput);
  if (!rustTopology) {
    throw new Error("[Liate DAG Error]: Rust Core engine (liate.wasm) is required for DAG validation. Run 'bun run build:rust'.");
  }
  return rustTopology;
}

/**
 * Layer [A] First-Class OOP Directed Acyclic Graph (DAG) Builder.
 * Enforces strict acyclicity and schedules independent branches in parallel topological waves
 * with multi-parent barrier joins and optional per-node `when` guards.
 */
export class DAG {
  public maxConcurrency?: number;
  public nodes: Record<string, DAGNodeSpec> = {};
  public edges: DAGEdgeSpec[] = [];

  constructor(options?: Partial<DAGSpec>) {
    if (options?.maxConcurrency !== undefined) {
      this.maxConcurrency = options.maxConcurrency;
    }
    if (options?.nodes) {
      for (const [id, spec] of Object.entries(options.nodes)) {
        this.node(id, spec as any);
      }
    }
    if (options?.edges) {
      for (const e of options.edges) {
        this.edge(e.from, e.to);
      }
    }
  }

  public setMaxConcurrency(limit: number): this {
    this.maxConcurrency = Math.max(1, limit);
    return this;
  }

  public node(
    id: string,
    handler: StepLike,
    opts?: { dependsOn?: string | string[]; when?: OrchestrationCondition }
  ): this {
    const spec = normalizeDAGNode(id, handler as any);
    if (typeof handler === "function") {
      spec.type = "fn";
      spec.fn = handler as StepExecutorFn;
    }
    if (opts?.dependsOn !== undefined) {
      const deps = Array.isArray(opts.dependsOn) ? opts.dependsOn : [opts.dependsOn];
      spec.dependsOn = [...new Set([...(spec.dependsOn || []), ...deps])];
    }
    if (opts?.when !== undefined) {
      spec.when = opts.when;
    }
    this.nodes[id] = spec;
    return this;
  }

  public edge(from: string | string[], to: string): this {
    const sources = Array.isArray(from) ? from : [from];
    for (const src of sources) {
      if (!this.edges.some((e) => e.from === src && e.to === to)) {
        this.edges.push({ from: src, to });
      }
    }
    return this;
  }

  public validate(): ValidatedDAGTopology {
    return validateDAG(this.toJSON());
  }

  public getTopologicalOrder(): string[] {
    return this.validate().order;
  }

  public getWaves(): string[][] {
    return this.validate().waves;
  }

  public static from(input: DAG | DAGSpec): DAG {
    if (input instanceof DAG) return input;
    return new DAG(input);
  }

  public toJSON(): DAGSpec {
    return {
      ...(this.maxConcurrency !== undefined ? { maxConcurrency: this.maxConcurrency } : {}),
      nodes: { ...this.nodes },
      ...(this.edges.length > 0 ? { edges: this.edges.map((e) => ({ ...e })) } : {})
    };
  }
}

/**
 * Layer [A] Topological Parallel Wave Execution Engine for DAGs.
 */
export class DAGRunner {
  private static buildParentPrev(parentIds: string[], input: string, nodes: Record<string, { text: string; data?: any }>): string {
    if (parentIds.length === 0) return input;
    if (parentIds.length === 1) return nodes[parentIds[0]]?.text ?? "";
    const joined: Record<string, string> = {};
    for (const pid of parentIds) {
      joined[pid] = nodes[pid]?.text ?? "";
    }
    return JSON.stringify(joined);
  }

  public static async execute(
    dagInput: DAG | DAGSpec,
    input: string,
    ctx: OrchestrationExecutionContext,
    options?: AgentExecutionOptions & { durable?: boolean; runId?: string }
  ): Promise<DAGRunResult> {
    const startTime = Date.now();
    const dag = DAG.from(dagInput);
    const topology = validateDAG(dag.toJSON());
    const maxConcurrency =
      dag.maxConcurrency && dag.maxConcurrency > 0 ? Math.floor(dag.maxConcurrency) : Number.POSITIVE_INFINITY;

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
      modelUsed: options?.model || "dag"
    };

    const visitedNodes: string[] = [];
    const skippedNodes: string[] = [];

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
            state.nodes[stepId] = out;
            state.steps[stepId] = out;
            visitedNodes.push(stepId);
            if (rec.data?.__liateSkipped) {
              skippedNodes.push(stepId);
            }
            state.agentSteps.push({
              step: state.agentSteps.length + 1,
              thought: `DAG node '${stepId}' (${rec.type}) [restored]`,
              output: rec.output,
              timestamp: Date.parse(rec.completedAt) || Date.now()
            });
          }
        } else if (options.resumeOnly) {
          throw new Error(`[Liate Durable Error]: DAG run '${options.runId}' not found in DurableRunStore.`);
        }
      } else if (options?.resumeOnly) {
        throw new Error("[Liate Durable Error]: Cannot resume DAG without a runId.");
      }
      if (!runRecord) {
        runRecord = await store.createRun(ctx.agentName, input, options?.runId);
      }
    } else if (options?.resumeOnly) {
      throw new Error("[Liate Durable Error]: Cannot resume DAG without a durable store.");
    }

    let stepCounter = visitedNodes.length;
    let lastExecutedId: string | undefined = visitedNodes[visitedNodes.length - 1];

    try {
      for (const wave of topology.waves) {
        for (let offset = 0; offset < wave.length; offset += maxConcurrency) {
          const batch = wave.slice(offset, offset + maxConcurrency);

          const batchResults = await Promise.all(
            batch.map(async (nodeId) => {
              // Idempotent durable skip if already completed prior to crash
              if (state.nodes[nodeId]) {
                return { nodeId, skipped: Boolean(state.nodes[nodeId].data?.__liateSkipped), result: state.nodes[nodeId], restored: true };
              }

              const nodeSpec = normalizeDAGNode(nodeId, dag.nodes[nodeId]);
              const parentPrev = this.buildParentPrev(topology.parents[nodeId], input, state.nodes);
              const nodeState: OrchestrationState = {
                ...state,
                prev: parentPrev
              };

              if (nodeSpec.when !== undefined) {
                const condOutcome = await evaluateCondition(nodeSpec.when, nodeState);
                const normalizedOutcome = condOutcome.trim().toLowerCase();
                if (normalizedOutcome === "false" || normalizedOutcome === "skip") {
                  return {
                    nodeId,
                    skipped: true,
                    result: { text: "", data: { __liateSkipped: true } },
                    restored: false
                  };
                }
              }

              const retries = Math.max(0, nodeSpec.retries ?? 0);
              const result = await withRetries(retries, () =>
                executeStepSpec(nodeSpec, nodeId, nodeState, ctx, options)
              );
              if (nodeState.modelUsed && nodeState.modelUsed !== state.modelUsed) {
                state.modelUsed = nodeState.modelUsed;
              }
              return { nodeId, skipped: false, result, restored: false };
            })
          );

          for (const item of batchResults) {
            if (item.restored) continue;
            state.nodes[item.nodeId] = item.result;
            state.steps[item.nodeId] = item.result;
            visitedNodes.push(item.nodeId);
            if (item.skipped) {
              skippedNodes.push(item.nodeId);
            } else {
              lastExecutedId = item.nodeId;
              state.prev = item.result.text;
            }

            const nodeSpec = dag.nodes[item.nodeId];
            const nodeType = item.skipped ? "skipped" : (nodeSpec?.type || (nodeSpec?.fn ? "fn" : "agent"));
            const agentStep: AgentStep = {
              step: state.agentSteps.length + 1,
              thought: `DAG node '${item.nodeId}' (${nodeType})`,
              output: item.result.text,
              timestamp: Date.now()
            };
            state.agentSteps.push(agentStep);
            options?.onStep?.(agentStep);

            if (store && runRecord) {
              await store.saveStepResult(
                runRecord.runId,
                stepCounter++,
                {
                  stepId: item.nodeId,
                  type: `dag_${nodeType}`,
                  output: item.result.text,
                  data: item.result.data,
                  completedAt: new Date().toISOString()
                },
                { ...state.sharedState }
              );
            }
          }
        }
      }

      const activeTerminals = topology.terminals.filter((id) => !skippedNodes.includes(id));
      let finalText = "";
      if (activeTerminals.length === 1) {
        finalText = state.nodes[activeTerminals[0]]?.text ?? "";
      } else if (activeTerminals.length > 1) {
        const merged: Record<string, string> = {};
        for (const id of activeTerminals) {
          merged[id] = state.nodes[id]?.text ?? "";
        }
        finalText = JSON.stringify(merged);
      } else if (lastExecutedId) {
        finalText = state.nodes[lastExecutedId]?.text ?? "";
      }

      if (store && runRecord) {
        await store.updateRunStatus(runRecord.runId, "completed", {
          finalOutput: finalText,
          sharedState: { ...state.sharedState }
        });
      }

      return {
        text: finalText,
        data: Object.keys(state.sharedState).length > 0 ? state.sharedState : undefined,
        steps: state.agentSteps,
        totalSteps: state.agentSteps.length,
        model: state.modelUsed,
        agentVersion: ctx.agentVersion,
        durationMs: Date.now() - startTime,
        finishReason: "stop",
        runId: runRecord?.runId,
        nodeOutputs: state.nodes,
        waves: topology.waves,
        visitedNodes,
        skippedNodes,
        state: state.sharedState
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
}
