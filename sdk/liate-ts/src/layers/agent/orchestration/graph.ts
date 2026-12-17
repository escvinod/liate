import type {
  GraphEdgeSpec,
  GraphSpec,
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

export const END = "__end__";

export interface GraphRunResult extends AgentRunResult {
  runId?: string;
  nodeOutputs: Record<string, { text: string; data?: any }>;
  visitedNodes: string[];
  state: Record<string, any>;
}

/**
 * Layer [A] OOP Directed & Cyclic State Graph Builder.
 * Supports nodes (`Step`, async fn, agent, subagent, tool), edges, conditional routing,
 * cycles guarded by `maxIterations`, and per-visit durable checkpointing.
 */
export class Graph {
  public entry: string = "";
  public maxIterations: number = 25;
  public nodes: Record<string, WorkflowStepSpec> = {};
  public edges: GraphEdgeSpec[] = [];

  constructor(options?: Partial<GraphSpec>) {
    if (options?.entry) this.entry = options.entry;
    if (options?.maxIterations !== undefined) this.maxIterations = options.maxIterations;
    if (options?.nodes) {
      for (const [id, spec] of Object.entries(options.nodes)) {
        this.node(id, spec);
      }
    }
    if (options?.edges) {
      for (const edge of options.edges) {
        this.edges.push({ ...edge });
      }
    }
  }

  public setEntry(nodeId: string): this {
    this.entry = nodeId;
    return this;
  }

  public node(id: string, handler: StepLike): this {
    const spec = normalizeStepSpec(handler);
    spec.id = id;
    if (spec.type === "fn" && typeof spec.fn === "function") {
      // Preserve function directly
    } else if (typeof handler === "function") {
      spec.type = "fn";
      spec.fn = handler as StepExecutorFn;
    }
    this.nodes[id] = spec;
    if (!this.entry) {
      this.entry = id;
    }
    return this;
  }

  public edge(from: string, to: string): this {
    this.edges.push({ from, to });
    return this;
  }

  public conditionalEdge(
    from: string,
    condition: OrchestrationCondition,
    routes?: Record<string, string>,
    defaultTarget?: string
  ): this {
    this.edges.push({
      from,
      condition,
      ...(routes ? { routes } : {}),
      ...(defaultTarget ? { defaultTarget } : {})
    });
    return this;
  }

  public static from(input: Graph | GraphSpec): Graph {
    if (input instanceof Graph) return input;
    return new Graph(input);
  }

  public toJSON(): GraphSpec {
    return {
      entry: this.entry,
      maxIterations: this.maxIterations,
      nodes: { ...this.nodes },
      edges: this.edges.map((e) => ({ ...e }))
    };
  }
}

/**
 * Layer [A] Directed/Cyclic State Graph Execution Engine.
 */
export class GraphRunner {
  private static async resolveNextNode(
    fromNode: string,
    edges: GraphEdgeSpec[],
    state: OrchestrationState
  ): Promise<string> {
    const outgoing = edges.filter((e) => e.from === fromNode);
    if (outgoing.length === 0) return END;

    for (const edge of outgoing) {
      if (edge.condition) {
        const key = await evaluateCondition(edge.condition, state);
        if (edge.routes) {
          if (key in edge.routes) {
            return edge.routes[key];
          }
          if (edge.defaultTarget) {
            return edge.defaultTarget;
          }
          continue;
        }
        return key || edge.defaultTarget || (() => {
          throw new Error(`[Liate Graph Error]: Conditional edge from '${fromNode}' returned no target and no defaultTarget.`);
        })();
      }
      if (edge.to) {
        return edge.to;
      }
    }

    throw new Error(`[Liate Graph Error]: No outgoing edge matched from node '${fromNode}'. Add a matching route, defaultTarget, or fallback edge to END.`);
  }

  public static async execute(
    graphInput: Graph | GraphSpec,
    input: string,
    ctx: OrchestrationExecutionContext,
    options?: AgentExecutionOptions & { durable?: boolean; runId?: string }
  ): Promise<GraphRunResult> {
    const startTime = Date.now();
    const graph = Graph.from(graphInput);
    const maxIterations = Math.max(1, graph.maxIterations || 25);

    if (!graph.entry || !graph.nodes[graph.entry]) {
      throw new Error(
        `[Liate Graph Error]: Entry node '${graph.entry || "(none)"}' is missing from Graph.nodes.`
      );
    }

    for (const edge of graph.edges) {
      if (!graph.nodes[edge.from]) {
        throw new Error(`[Liate Graph Error]: Edge source node '${edge.from}' does not exist in Graph.nodes.`);
      }
      if (edge.to && edge.to !== END && !graph.nodes[edge.to]) {
        throw new Error(`[Liate Graph Error]: Edge target node '${edge.to}' does not exist in Graph.nodes.`);
      }
      if (edge.defaultTarget && edge.defaultTarget !== END && !graph.nodes[edge.defaultTarget]) {
        throw new Error(`[Liate Graph Error]: Edge defaultTarget '${edge.defaultTarget}' does not exist in Graph.nodes.`);
      }
      if (edge.routes) {
        for (const [routeKey, target] of Object.entries(edge.routes)) {
          if (target !== END && !graph.nodes[target]) {
            throw new Error(
              `[Liate Graph Error]: Edge route '${routeKey}' -> '${target}' from '${edge.from}' does not exist in Graph.nodes.`
            );
          }
        }
      }
    }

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
      modelUsed: options?.model || "graph"
    };

    const visitedNodes: string[] = [];
    let currentNode: string = graph.entry;
    let visitIdx = 0;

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
          const entries = Object.values(existing.stepOutputs).sort((a, b) => {
            const ai = typeof a.data?.visitIndex === "number" ? a.data.visitIndex : parseInt(a.stepId, 10) || 0;
            const bi = typeof b.data?.visitIndex === "number" ? b.data.visitIndex : parseInt(b.stepId, 10) || 0;
            return ai - bi;
          });
          for (const rec of entries) {
            const nodeId = rec.data?.nodeId || rec.stepId;
            const nodeData = rec.data?.rawData;
            state.nodes[nodeId] = { text: rec.output, data: nodeData };
            state.steps[nodeId] = { text: rec.output, data: nodeData };
            state.prev = rec.output;
            if (rec.data?.sharedState && typeof rec.data.sharedState === "object") {
              Object.assign(state.sharedState, rec.data.sharedState);
            }
            visitedNodes.push(nodeId);
            state.agentSteps.push({
              step: state.agentSteps.length + 1,
              thought: `Graph node '${nodeId}' [restored visit ${visitIdx + 1}]`,
              output: rec.output,
              timestamp: Date.parse(rec.completedAt) || Date.now()
            });
            visitIdx++;
            currentNode = rec.data?.nextNode || END;
          }
        } else if (options.resumeOnly) {
          throw new Error(`[Liate Durable Error]: Graph run '${options.runId}' not found in DurableRunStore.`);
        }
      } else if (options?.resumeOnly) {
        throw new Error("[Liate Durable Error]: Cannot resume Graph without a runId.");
      }
      if (!runRecord) {
        runRecord = await store.createRun(ctx.agentName, input, options?.runId);
      }
    } else if (options?.resumeOnly) {
      throw new Error("[Liate Durable Error]: Cannot resume Graph without a durable store.");
    }

    try {
      while (currentNode && currentNode !== END) {
        if (visitIdx >= maxIterations) {
          throw new Error(
            `[Liate Graph Error]: Graph exceeded maxIterations (${maxIterations}) at node '${currentNode}'.`
          );
        }

        const nodeSpec = graph.nodes[currentNode];
        if (!nodeSpec) {
          throw new Error(
            `[Liate Graph Error]: Target node '${currentNode}' does not exist in Graph.nodes.`
          );
        }

        const normalizedNode = normalizeStepSpec(nodeSpec);
        const nodeType = normalizedNode.type || (normalizedNode.fn ? "fn" : "agent");
        const retries = Math.max(0, normalizedNode.retries ?? 0);

        const result = await withRetries(retries, () =>
          executeStepSpec(normalizedNode, currentNode, state, ctx, options)
        );

        state.nodes[currentNode] = result;
        state.steps[currentNode] = result;
        state.prev = result.text;
        visitedNodes.push(currentNode);

        const agentStep: AgentStep = {
          step: state.agentSteps.length + 1,
          thought: `Graph node '${currentNode}' (${nodeType}) [visit ${visitIdx + 1}]`,
          output: result.text,
          timestamp: Date.now()
        };
        state.agentSteps.push(agentStep);
        options?.onStep?.(agentStep);

        const nextNode = await this.resolveNextNode(currentNode, graph.edges, state);

        if (store && runRecord) {
          const visitKey = `${String(visitIdx).padStart(4, "0")}_${currentNode}`;
          await store.saveStepResult(
            runRecord.runId,
            visitIdx,
            {
              stepId: visitKey,
              type: "graph_node",
              output: result.text,
              data: {
                nodeId: currentNode,
                visitIndex: visitIdx,
                nextNode,
                rawData: result.data,
                sharedState: { ...state.sharedState }
              },
              completedAt: new Date().toISOString()
            },
            { ...state.sharedState }
          );
        }

        currentNode = nextNode;
        visitIdx++;
      }

      if (store && runRecord) {
        await store.updateRunStatus(runRecord.runId, "completed", {
          finalOutput: state.prev,
          sharedState: { ...state.sharedState }
        });
      }

      return {
        text: state.prev,
        data: Object.keys(state.sharedState).length > 0 ? state.sharedState : undefined,
        steps: state.agentSteps,
        totalSteps: state.agentSteps.length,
        model: state.modelUsed,
        agentVersion: ctx.agentVersion,
        durationMs: Date.now() - startTime,
        finishReason: "stop",
        runId: runRecord?.runId,
        nodeOutputs: state.nodes,
        visitedNodes,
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
