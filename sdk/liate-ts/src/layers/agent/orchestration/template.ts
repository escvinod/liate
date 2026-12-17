import type { OrchestrationCondition } from "@/core/spec";
import type { AgentStep } from "@/layers/agent/types";

export interface OrchestrationState {
  input: string;
  prev: string;
  steps: Record<string, { text: string; data?: any }>;
  nodes: Record<string, { text: string; data?: any }>;
  sharedState: Record<string, any>;
  agentSteps: AgentStep[];
  modelUsed: string;
}

/**
 * Resolves dotted lookup paths like `steps.fetch.text`, `nodes.draft.data.score`, or `state.count`.
 */
export function lookupStateValue(expr: string, state: OrchestrationState): any {
  if (expr === "input") return state.input;
  if (expr === "prev") return state.prev;

  const parts = expr.split(".");
  const rootKey = parts[0];
  if (rootKey === "steps" || rootKey === "nodes") {
    const map = rootKey === "steps" ? state.steps : state.nodes;
    let current: any = map[parts[1]];
    if (parts.length === 2) return current?.text ?? "";
    for (let i = 2; i < parts.length && current !== undefined && current !== null; i++) {
      current = current[parts[i]];
    }
    return current ?? "";
  }

  if (rootKey === "state") {
    let current: any = state.sharedState;
    for (let i = 1; i < parts.length && current !== undefined && current !== null; i++) {
      current = current[parts[i]];
    }
    return current ?? "";
  }

  return "";
}

/**
 * Interpolates `{{input}}`, `{{prev}}`, `{{steps.<id>.text|data}}`, `{{nodes.<id>.text|data}}`, and `{{state.<key>}}`.
 */
export function interpolateTemplate(template: string, state: OrchestrationState): string {
  return template.replace(/\{\{\s*([^}]+)\s*\}\}/g, (_match, exprRaw) => {
    const val = lookupStateValue(String(exprRaw).trim(), state);
    if (val === undefined || val === null) return "";
    return typeof val === "string" ? val : JSON.stringify(val);
  });
}

/**
 * Recursively resolves template strings inside a tool argument dictionary.
 */
export function resolveArgs(
  args: Record<string, unknown> | undefined,
  state: OrchestrationState
): Record<string, any> {
  if (!args) return {};
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === "string") {
      out[k] = interpolateTemplate(v, state);
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = resolveArgs(v as Record<string, unknown>, state);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function stripQuotes(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Evaluates a function condition or safe declarative expression string without eval().
 * Supports `contains`/`includes`, `==`, `!=`, `>=`, `<=`, `>`, `<`, or direct `{{...}}` routing keys.
 */
export async function evaluateCondition(
  condition: OrchestrationCondition | undefined,
  state: OrchestrationState
): Promise<string> {
  if (!condition) return "default";

  if (typeof condition === "function") {
    const outcome = await condition({
      input: state.input,
      prev: state.prev,
      steps: state.steps,
      nodes: state.nodes,
      state: state.sharedState
    });
    return typeof outcome === "boolean" ? (outcome ? "true" : "false") : String(outcome);
  }

  const expr = interpolateTemplate(condition, state).trim();
  if (!expr) return "default";

  const containsMatch = expr.match(/^([\s\S]+?)\s+(?:contains|includes)\s+([\s\S]+)$/i);
  if (containsMatch) {
    const left = stripQuotes(containsMatch[1]);
    const right = stripQuotes(containsMatch[2]);
    return left.includes(right) ? "true" : "false";
  }

  const cmpMatch = expr.match(/^([\s\S]+?)\s*(===|==|!==|!=|>=|<=|>|<)\s*([\s\S]+)$/);
  if (cmpMatch) {
    const leftRaw = stripQuotes(cmpMatch[1]);
    const op = cmpMatch[2];
    const rightRaw = stripQuotes(cmpMatch[3]);
    const leftNum = Number(leftRaw);
    const rightNum = Number(rightRaw);
    const numeric = leftRaw !== "" && rightRaw !== "" && !Number.isNaN(leftNum) && !Number.isNaN(rightNum);

    let ok = false;
    switch (op) {
      case "===":
      case "==":
        ok = numeric ? leftNum === rightNum : leftRaw === rightRaw;
        break;
      case "!==":
      case "!=":
        ok = numeric ? leftNum !== rightNum : leftRaw !== rightRaw;
        break;
      case ">=":
        ok = leftNum >= rightNum;
        break;
      case "<=":
        ok = leftNum <= rightNum;
        break;
      case ">":
        ok = leftNum > rightNum;
        break;
      case "<":
        ok = leftNum < rightNum;
        break;
    }
    return ok ? "true" : "false";
  }

  return expr;
}
