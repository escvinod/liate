import { Scorers, type EvalScorer } from "@/layers/agent/eval/scorers";
import type { EvalCase } from "@/layers/agent/eval/runner";

export type EvalScorerSpec =
  | string
  | {
      type: string;
      expected?: string;
      substring?: string;
      caseSensitive?: boolean;
      pattern?: string;
      flags?: string;
      tools?: string[];
      ordered?: boolean;
      maxMs?: number;
    };

export interface EvalCaseInputSpec {
  id?: string;
  name?: string;
  input: string;
  expected?: string;
  scorers?: EvalScorerSpec[];
}

export function resolveEvalScorer(spec: EvalScorerSpec): EvalScorer {
  if (typeof spec === "string") {
    const key = spec.trim();
    if (key === "exactMatch") return Scorers.exactMatch();
    if (key === "contains") return Scorers.contains();
    if (key === "jsonValid") return Scorers.jsonValid();
    throw new Error(`[Liate Eval Error]: Unsupported string scorer '${spec}'. Use exactMatch, contains, jsonValid, or an object spec.`);
  }

  if (!spec || typeof spec !== "object" || typeof spec.type !== "string") {
    throw new Error("[Liate Eval Error]: Invalid scorer spec; expected string or object with 'type'.");
  }

  switch (spec.type) {
    case "exactMatch":
      return Scorers.exactMatch(spec.expected, Boolean(spec.caseSensitive));
    case "contains":
      return Scorers.contains(spec.substring ?? spec.expected, Boolean(spec.caseSensitive));
    case "jsonValid":
      return Scorers.jsonValid();
    case "regex":
      if (!spec.pattern) {
        throw new Error("[Liate Eval Error]: regex scorer requires 'pattern'.");
      }
      return Scorers.regex(new RegExp(spec.pattern, spec.flags || ""));
    case "toolCallMatch":
      return Scorers.toolCallMatch(Array.isArray(spec.tools) ? spec.tools : [], Boolean(spec.ordered));
    case "latencyBudget":
      if (typeof spec.maxMs !== "number" || !Number.isFinite(spec.maxMs) || spec.maxMs <= 0) {
        throw new Error("[Liate Eval Error]: latencyBudget scorer requires positive number 'maxMs'.");
      }
      return Scorers.latencyBudget(spec.maxMs);
    default:
      throw new Error(`[Liate Eval Error]: Unknown scorer type '${spec.type}'.`);
  }
}

export function buildEvalCasesFromSpecs(rawCases: EvalCaseInputSpec[]): EvalCase[] {
  if (!Array.isArray(rawCases) || rawCases.length === 0) {
    throw new Error("[Liate Eval Error]: 'cases' must be a non-empty array.");
  }
  return rawCases.map((c, idx) => {
    if (!c || typeof c.input !== "string" || !c.input.trim()) {
      throw new Error(`[Liate Eval Error]: Case at index ${idx} is missing required string 'input'.`);
    }
    return {
      id: c.id || `case_${idx + 1}`,
      name: c.name || c.id || `Case ${idx + 1}`,
      input: c.input,
      ...(c.expected !== undefined ? { expected: c.expected } : {}),
      ...(Array.isArray(c.scorers) && c.scorers.length > 0
        ? { scorers: c.scorers.map(resolveEvalScorer) }
        : {})
    };
  });
}
