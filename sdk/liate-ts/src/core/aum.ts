import type { AgentModule } from "@/core/spec";
import { AUMSchema } from "@/core/aum-schema";
import {
  containsLiveJsRuntimeValues,
  rustAumNormalize,
  rustAumParse,
  rustAumResolveEnvironment
} from "@/core/rust-bridge";
import { Step } from "@/layers/agent/orchestration/step";
import { Workflow } from "@/layers/agent/orchestration/workflow";
import { DAG } from "@/layers/agent/orchestration/dag";
import { Graph, END } from "@/layers/agent/orchestration/graph";
import { validateMultiAgentSpec } from "@/layers/agent/orchestration/multi-agent";
import { Plan } from "@/layers/agent/orchestration/plan";
import { resolveEnvVars } from "@/layers/environment/env/loader";

function toStaticValidationSkeleton(parsedModule: AgentModule): Record<string, any> {
  const a = typeof parsedModule.A === "object" && parsedModule.A !== null
    ? parsedModule.A
    : { name: String(parsedModule.A || "") };
  const rawDag = (a as any).dag;
  const dag = rawDag && typeof rawDag === "object"
    ? (typeof rawDag.toJSON === "function" ? rawDag.toJSON() : rawDag)
    : undefined;
  const rawGraph = (a as any).graph;
  const graph = rawGraph && typeof rawGraph === "object"
    ? (typeof rawGraph.toJSON === "function" ? rawGraph.toJSON() : rawGraph)
    : undefined;

  return {
    ...(parsedModule.L !== undefined ? { L: parsedModule.L } : {}),
    A: {
      name: a.name,
      ...(a.minLiateVersion ? { minLiateVersion: a.minLiateVersion } : {}),
      ...((a as any).min_liate_version ? { min_liate_version: (a as any).min_liate_version } : {}),
      ...((a as any).framework
        ? { framework: typeof (a as any).framework === "object" ? { type: (a as any).framework.type ?? "custom" } : (a as any).framework }
        : {}),
      ...(dag && typeof dag === "object"
        ? {
            dag: {
              nodes: Object.fromEntries(
                Object.entries(dag.nodes || {}).map(([id, node]: [string, any]) => [
                  id,
                  node && typeof node === "object" && Array.isArray(node.dependsOn)
                    ? { dependsOn: node.dependsOn }
                    : {}
                ])
              ),
              edges: Array.isArray(dag.edges) ? dag.edges : []
            }
          }
        : {}),
      ...(graph && typeof graph === "object"
        ? {
            graph: {
              entry: graph.entry,
              nodes: Object.fromEntries(Object.keys(graph.nodes || {}).map((id) => [id, {}])),
              edges: Array.isArray(graph.edges)
                ? graph.edges.map((e: any) => ({
                    from: e.from,
                    ...(e.to ? { to: e.to } : {}),
                    ...(e.defaultTarget ? { defaultTarget: e.defaultTarget } : {}),
                    ...(e.routes ? { routes: e.routes } : {})
                  }))
                : []
            }
          }
        : {})
    }
  };
}

function unwrapSerializable(val: any): any {
  if (val && typeof val === "object" && typeof val.toJSON === "function") {
    return val.toJSON();
  }
  return val;
}

function normalizeOrchestrationA(rawA: any): any {
  const baseA = typeof rawA === "string" ? { name: rawA } : (rawA ? { ...rawA } : {});
  if (baseA.workflow !== undefined) {
    const wf = unwrapSerializable(baseA.workflow);
    if (Array.isArray(wf)) {
      baseA.workflow = wf.map((item) => {
        const unwrapped = unwrapSerializable(item);
        return typeof unwrapped === "function"
          ? { type: "fn", fn: unwrapped }
          : typeof unwrapped === "string"
            ? { type: "agent", prompt: unwrapped }
            : unwrapped;
      });
    } else if (wf && typeof wf === "object" && Array.isArray(wf.steps)) {
      baseA.workflow = wf.steps.map(unwrapSerializable);
    } else {
      baseA.workflow = wf;
    }
  }
  if (baseA.dag !== undefined) {
    const d = unwrapSerializable(baseA.dag);
    if (d && typeof d === "object" && d.nodes && typeof d.nodes === "object") {
      const normalizedNodes: Record<string, any> = {};
      for (const [k, v] of Object.entries(d.nodes)) {
        const unwrapped = unwrapSerializable(v);
        normalizedNodes[k] = typeof unwrapped === "function"
          ? { id: k, type: "fn", fn: unwrapped }
          : typeof unwrapped === "string"
            ? { id: k, type: "agent", prompt: unwrapped }
            : { id: k, ...unwrapped };
      }
      d.nodes = normalizedNodes;
    }
    baseA.dag = d;
  }
  if (baseA.graph !== undefined) {
    const g = unwrapSerializable(baseA.graph);
    if (g && typeof g === "object" && g.nodes && typeof g.nodes === "object") {
      const normalizedNodes: Record<string, any> = {};
      for (const [k, v] of Object.entries(g.nodes)) {
        const unwrapped = unwrapSerializable(v);
        normalizedNodes[k] = typeof unwrapped === "function"
          ? { id: k, type: "fn", fn: unwrapped }
          : typeof unwrapped === "string"
            ? { id: k, type: "agent", prompt: unwrapped }
            : { id: k, ...unwrapped };
      }
      g.nodes = normalizedNodes;
    }
    baseA.graph = g;
  }
  if (baseA.plan !== undefined && typeof baseA.plan !== "boolean") {
    baseA.plan = unwrapSerializable(baseA.plan);
  }
  if (baseA.team !== undefined) {
    baseA.team = unwrapSerializable(baseA.team);
  }
  if (typeof baseA.framework === "function") {
    baseA.framework = { type: "custom", execute: baseA.framework };
  }
  return baseA;
}

export { AUMSchema };

export class AUM {
  /**
   * Normalizes module properties supporting pure LIATE authoring:
   * 1. Canonical Lowercase: llm, integration, agent, tools, environment
   * 2. Shorthand: L, I, A, T, E
   * 3. Full Name: LLM, Integration, Agent, Tools, Environment
   */
  public static normalize(rawObj: any): any {
    if (!rawObj || typeof rawObj !== "object") return rawObj;

    if (!containsLiveJsRuntimeValues(rawObj)) {
      const rustNormalized = rustAumNormalize(rawObj);
      if (rustNormalized) return rustNormalized;
    }

    const L = rawObj.L ?? rawObj.LLM ?? rawObj.llm;
    const I = rawObj.I ?? rawObj.Integration ?? rawObj.integration;
    const A = rawObj.A ?? rawObj.Agent ?? rawObj.agent;
    const T = rawObj.T ?? rawObj.Tools ?? rawObj.tools;
    const E = rawObj.E ?? rawObj.Environment ?? rawObj.environment;

    return {
      ...rawObj,
      L,
      I: I ?? {},
      A: normalizeOrchestrationA(A),
      T: T ?? [],
      E: E ?? {}
    };
  }

  public static parse(moduleOrJson: string | object): AgentModule {
    let rawObj: any;

    if (typeof moduleOrJson === "string") {
      const rustRes = rustAumParse(moduleOrJson);
      if (rustRes) {
        if (rustRes.ok) {
          const parsedModule = rustRes.data as AgentModule;
          const rawTeamSpec = typeof parsedModule.A === "object" ? (parsedModule.A as any)?.team : undefined;
          if (rawTeamSpec && typeof rawTeamSpec === "object") {
            try {
              validateMultiAgentSpec(rawTeamSpec);
            } catch (err: any) {
              throw new Error(`Invalid AUM Module: [A.team] ${err?.message || err}`);
            }
          }
          return parsedModule;
        }
        if (!rustRes.dynamicRequired) {
          throw new Error(rustRes.error);
        }
      }

      const trimmed = moduleOrJson.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
          rawObj = JSON.parse(moduleOrJson);
        } catch (err: any) {
          throw new Error(`Failed to parse AUM module JSON: ${err.message}`);
        }
      } else if (trimmed.includes("class ") || trimmed.includes("extends liate") || trimmed.includes("export ")) {
        try {
          let code = trimmed
            .replace(/import\s+[\s\S]*?;/g, "")
            .replace(/export\s+default\s+/g, "")
            .replace(/export\s+/g, "")
            .replace(/extends\s+(liate|Liate)/g, "")
            .replace(/if\s*\(import\.meta\.main\)[\s\S]*$/, "");

          const match = code.match(/class\s+([A-Za-z0-9_]+)/);
          const className = match ? match[1] : "Agent";
          const fn = new Function("Step", "Workflow", "DAG", "Graph", "Plan", "END", code + `\n return new ${className}();`);
          const inst = fn(Step, Workflow, DAG, Graph, Plan, END);
          rawObj = {
            L: inst.L ?? inst.LLM ?? inst.llm,
            I: inst.I ?? inst.Integration ?? inst.integration,
            A: inst.A ?? inst.Agent ?? inst.agent,
            T: inst.T ?? inst.Tools ?? inst.tools,
            E: inst.E ?? inst.Environment ?? inst.environment
          };
        } catch (err: any) {
          throw new Error(`Failed to parse agent TypeScript/JavaScript definition: ${err.message}`);
        }
      } else {
        try {
          rawObj = JSON.parse(moduleOrJson);
        } catch (err: any) {
          throw new Error(`Failed to parse AUM module: ${err.message}`);
        }
      }
    } else {
      if (moduleOrJson && typeof moduleOrJson === "object" && !containsLiveJsRuntimeValues(moduleOrJson)) {
        const rustRes = rustAumParse(JSON.stringify(moduleOrJson));
        if (rustRes) {
          if (rustRes.ok) {
            const parsedModule = rustRes.data as AgentModule;
            const rawTeamSpec = typeof parsedModule.A === "object" ? (parsedModule.A as any)?.team : undefined;
            if (rawTeamSpec && typeof rawTeamSpec === "object") {
              try {
                validateMultiAgentSpec(rawTeamSpec);
              } catch (err: any) {
                throw new Error(`Invalid AUM Module: [A.team] ${err?.message || err}`);
              }
            }
            return parsedModule;
          }
          if (!rustRes.dynamicRequired) {
            throw new Error(rustRes.error);
          }
        }
      }
      rawObj = moduleOrJson;
    }

    const normalized = AUM.normalize(rawObj);
    const result = AUMSchema.safeParse(normalized);

    if (!result.success) {
      const issues = result.error.issues.map((i) => `[${i.path.join(".")}] ${i.message}`).join(", ");
      const hint = normalized.L === undefined
        ? " Declare 'llm' (or shorthand 'L') with an explicit '<provider>/<model>'."
        : "";
      throw new Error(`Invalid AUM Module: ${issues}${hint}`);
    }

    const parsedModule = result.data as AgentModule;
    const rustSkeletonCheck = rustAumParse(JSON.stringify(toStaticValidationSkeleton(parsedModule)));
    if (rustSkeletonCheck && !rustSkeletonCheck.ok && !rustSkeletonCheck.dynamicRequired) {
      throw new Error(rustSkeletonCheck.error);
    }

    const rawTeamSpec = typeof parsedModule.A === "object" ? (parsedModule.A as any)?.team : undefined;
    const teamSpec = rawTeamSpec && typeof rawTeamSpec === "object"
      ? (typeof (rawTeamSpec as any).toJSON === "function" ? (rawTeamSpec as any).toJSON() : rawTeamSpec)
      : undefined;
    if (teamSpec && typeof teamSpec === "object") {
      try {
        validateMultiAgentSpec(teamSpec);
      } catch (err: any) {
        throw new Error(`Invalid AUM Module: [A.team] ${err?.message || err}`);
      }
    }

    return parsedModule;
  }

  public static resolveEnvironment(
    module: AgentModule,
    customEnv: Record<string, string | undefined> = process.env
  ): AgentModule {
    const safeE: Record<string, any> = {};
    for (const [k, v] of Object.entries(module.E || {})) {
      if (k === "logs" && typeof v !== "string") continue;
      safeE[k] = v;
    }

    const rustResolved = rustAumResolveEnvironment({ E: safeE }, customEnv);
    if (rustResolved?.E && typeof rustResolved.E === "object") {
      return { ...module, E: rustResolved.E };
    }

    return {
      ...module,
      E: resolveEnvVars(safeE, customEnv)
    };
  }
}

