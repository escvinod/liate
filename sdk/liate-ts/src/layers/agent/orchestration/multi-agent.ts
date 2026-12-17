import type {
  AgentExecutionOptions,
  AgentRunResult,
  AgentStep,
  AgentTool,
  BlackboardMessage,
  MultiAgentMemberMeta,
  MultiAgentMode,
  MultiAgentResult,
  MultiAgentSpec,
  MultiAgentSwarmStrategy,
  MultiAgentTurn
} from "@/layers/agent/types";
import type { AgentLogger } from "@/layers/environment/logs";
import { A2AClient } from "@/layers/agent/a2a/client";

export type MultiAgentTarget =
  | { run: (input: string, options?: AgentExecutionOptions) => Promise<AgentRunResult>; [key: string]: any }
  | (new (...args: any[]) => { run: (input: string, options?: AgentExecutionOptions) => Promise<AgentRunResult> })
  | ((input: string, ctx: MultiAgentMemberCallContext) => Promise<any> | any)
  | string
  | Record<string, any>;

export interface MultiAgentMemberCallContext {
  memberKey: string;
  mode: MultiAgentMode;
  goal: string;
  round: number;
  blackboard: {
    state: Record<string, any>;
    messages: BlackboardMessage[];
  };
  outputs: Record<string, { text: string; data?: any; model: string; durationMs: number }>;
  options?: AgentExecutionOptions;
}

export interface MultiAgentBuilderOptions {
  name?: string;
  mode?: MultiAgentMode;
  agents?: Record<string, MultiAgentTarget>;
  supervisor?: MultiAgentTarget | string;
  moderator?: MultiAgentTarget | string;
  synthesizer?: MultiAgentTarget | string;
  entry?: string;
  order?: string[];
  strategy?: MultiAgentSwarmStrategy;
  maxTurns?: number;
  maxHandoffs?: number;
  maxRounds?: number;
  maxConcurrency?: number;
  blackboard?: Record<string, any>;
  roles?: Record<string, MultiAgentMemberMeta>;
}

function resolveMemberTarget(raw: MultiAgentTarget, fallbackName: string): {
  kind: "instance" | "fn" | "a2a" | "spec";
  target: any;
} {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^https?:\/\//i.test(trimmed)) {
      return { kind: "a2a", target: trimmed };
    }
    throw new Error(
      `[Liate MultiAgent Error]: String target for member '${fallbackName}' must be a valid http(s) A2A URL (received '${raw}').`
    );
  }
  if (typeof raw === "function") {
    if (raw.prototype && typeof raw.prototype.run === "function") {
      return { kind: "instance", target: new (raw as new () => any)() };
    }
    return { kind: "fn", target: raw };
  }
  if (raw && typeof raw === "object") {
    if (typeof (raw as any).run === "function") {
      return { kind: "instance", target: raw };
    }
    if ((raw as any).a2aUrl && typeof (raw as any).a2aUrl === "string") {
      return { kind: "a2a", target: (raw as any).a2aUrl };
    }
    return { kind: "spec", target: raw };
  }
  throw new Error(`[Liate MultiAgent Error]: Invalid member target for '${fallbackName}'.`);
}

function serializeTarget(raw: MultiAgentTarget): any {
  if (typeof raw === "string") return raw;
  if (typeof raw === "function") {
    return raw.prototype && typeof raw.prototype.run === "function"
      ? { type: "class", name: raw.name || "AgentClass" }
      : { type: "fn", name: raw.name || "fn" };
  }
  if (raw && typeof raw === "object") {
    if (typeof (raw as any).toModule === "function") {
      return (raw as any).toModule();
    }
    if (typeof (raw as any).toJSON === "function") {
      return (raw as any).toJSON();
    }
    if (typeof (raw as any).run === "function") {
      return { type: "agent_instance", name: (raw as any).name || raw.constructor?.name || "Agent" };
    }
    return { ...raw };
  }
  return raw;
}

function safeToolKey(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, "_");
}

function formatBlackboardContext(
  blackboard: { state: Record<string, any>; messages: BlackboardMessage[] },
  extra: Record<string, any> = {}
): string {
  const sections: string[] = [];
  if (Object.keys(blackboard.state).length > 0) {
    sections.push(`[Shared Blackboard State]:\n${JSON.stringify(blackboard.state, null, 2)}`);
  }
  if (blackboard.messages.length > 0) {
    const recent = blackboard.messages.slice(-8).map(
      (m) => `- ${m.from}${m.to ? ` -> ${m.to}` : ""} (round ${m.round}): ${m.content}`
    );
    sections.push(`[Recent Team Transcript]:\n${recent.join("\n")}`);
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null && String(v).length > 0) {
      sections.push(`[${k}]: ${typeof v === "string" ? v : JSON.stringify(v)}`);
    }
  }
  return sections.join("\n\n");
}

/**
 * First-class OOP Multi-Agent Orchestrator supporting 5 coordination topologies:
 *   1. `supervisor` — central coordinator agent delegates dynamically to specialist agents
 *   2. `handoff`    — direct peer-to-peer control transfer across specialist agents
 *   3. `swarm`      — shared-blackboard group collaboration (round-robin or moderator)
 *   4. `broadcast`  — concurrent fan-out across specialist agents + synthesizer merge
 *   5. `pipeline`   — deterministic sequential chain across heterogeneous agents
 */
export class MultiAgent {
  public readonly name: string;
  public mode: MultiAgentMode;
  public agents: Record<string, MultiAgentTarget>;
  public supervisorTarget?: MultiAgentTarget | string;
  public moderatorTarget?: MultiAgentTarget | string;
  public synthesizerTarget?: MultiAgentTarget | string;
  public entry?: string;
  public order: string[];
  public strategy: MultiAgentSwarmStrategy;
  public maxTurns: number;
  public maxHandoffs: number;
  public maxRounds: number;
  public maxConcurrency?: number;
  public initialBlackboard: Record<string, any>;
  public roles: Record<string, MultiAgentMemberMeta>;

  constructor(options: MultiAgentBuilderOptions = {}) {
    this.name = options.name || "multi-agent-team";
    this.mode = options.mode || "supervisor";
    this.agents = { ...(options.agents || {}) };
    this.supervisorTarget = options.supervisor;
    this.moderatorTarget = options.moderator;
    this.synthesizerTarget = options.synthesizer;
    this.entry = options.entry;
    this.order = options.order ? [...options.order] : Object.keys(this.agents);
    this.strategy = options.strategy || "round-robin";
    this.maxTurns = Math.max(1, options.maxTurns ?? 10);
    this.maxHandoffs = Math.max(1, options.maxHandoffs ?? 8);
    this.maxRounds = Math.max(1, options.maxRounds ?? 2);
    this.maxConcurrency = options.maxConcurrency;
    this.initialBlackboard = { ...(options.blackboard || {}) };
    this.roles = { ...(options.roles || {}) };
  }

  public static supervisor(options: Omit<MultiAgentBuilderOptions, "mode">): MultiAgent {
    return new MultiAgent({ ...options, mode: "supervisor" });
  }

  public static handoff(options: Omit<MultiAgentBuilderOptions, "mode">): MultiAgent {
    return new MultiAgent({ ...options, mode: "handoff" });
  }

  public static swarm(options: Omit<MultiAgentBuilderOptions, "mode">): MultiAgent {
    return new MultiAgent({ ...options, mode: "swarm" });
  }

  public static broadcast(options: Omit<MultiAgentBuilderOptions, "mode">): MultiAgent {
    return new MultiAgent({ ...options, mode: "broadcast" });
  }

  public static pipeline(
    order: string[],
    agents: Record<string, MultiAgentTarget>,
    options: Omit<MultiAgentBuilderOptions, "mode" | "order" | "agents"> = {}
  ): MultiAgent {
    return new MultiAgent({ ...options, mode: "pipeline", order, agents });
  }

  public addAgent(name: string, target: MultiAgentTarget, meta?: MultiAgentMemberMeta): this {
    this.agents[name] = target;
    if (!this.order.includes(name)) {
      this.order.push(name);
    }
    if (meta) {
      this.roles[name] = meta;
    }
    return this;
  }

  public setEntry(name: string): this {
    this.entry = name;
    return this;
  }

  public setSupervisor(target: MultiAgentTarget | string): this {
    this.supervisorTarget = target;
    return this;
  }

  public setModerator(target: MultiAgentTarget | string): this {
    this.moderatorTarget = target;
    return this;
  }

  public setSynthesizer(target: MultiAgentTarget | string): this {
    this.synthesizerTarget = target;
    return this;
  }

  public setBlackboard(initialState: Record<string, any>): this {
    this.initialBlackboard = { ...initialState };
    return this;
  }

  public validate(): void {
    validateMultiAgentSpec(this.toRuntimeSpec());
  }

  public toRuntimeSpec(): MultiAgentSpec & {
    _rawAgents: Record<string, MultiAgentTarget>;
    _rawSupervisor?: MultiAgentTarget | string;
    _rawModerator?: MultiAgentTarget | string;
    _rawSynthesizer?: MultiAgentTarget | string;
  } {
    return {
      name: this.name,
      mode: this.mode,
      agents: Object.fromEntries(Object.entries(this.agents).map(([k, v]) => [k, serializeTarget(v)])),
      _rawAgents: { ...this.agents },
      ...(this.supervisorTarget !== undefined ? { _rawSupervisor: this.supervisorTarget } : {}),
      ...(this.moderatorTarget !== undefined ? { _rawModerator: this.moderatorTarget } : {}),
      ...(this.synthesizerTarget !== undefined ? { _rawSynthesizer: this.synthesizerTarget } : {}),
      ...(this.supervisorTarget !== undefined
        ? {
            supervisor:
              typeof this.supervisorTarget === "string"
                ? this.supervisorTarget
                : serializeTarget(this.supervisorTarget)
          }
        : {}),
      ...(this.moderatorTarget !== undefined
        ? {
            moderator:
              typeof this.moderatorTarget === "string"
                ? this.moderatorTarget
                : serializeTarget(this.moderatorTarget)
          }
        : {}),
      ...(this.synthesizerTarget !== undefined
        ? {
            synthesizer:
              typeof this.synthesizerTarget === "string"
                ? this.synthesizerTarget
                : serializeTarget(this.synthesizerTarget)
          }
        : {}),
      ...(this.entry ? { entry: this.entry } : {}),
      ...(this.order.length > 0 ? { order: [...this.order] } : {}),
      strategy: this.strategy,
      maxTurns: this.maxTurns,
      maxHandoffs: this.maxHandoffs,
      maxRounds: this.maxRounds,
      ...(this.maxConcurrency !== undefined ? { maxConcurrency: this.maxConcurrency } : {}),
      ...(Object.keys(this.initialBlackboard).length > 0 ? { blackboard: { ...this.initialBlackboard } } : {}),
      ...(Object.keys(this.roles).length > 0 ? { roles: { ...this.roles } } : {})
    };
  }

  public toJSON(): MultiAgentSpec {
    const {
      _rawAgents: _raw,
      _rawSupervisor: _rs,
      _rawModerator: _rm,
      _rawSynthesizer: _rsyn,
      ...clean
    } = this.toRuntimeSpec();
    return clean;
  }

  public async run(prompt: string, options?: MultiAgentRunOptions): Promise<MultiAgentResult> {
    return MultiAgentRunner.execute(this, prompt, options);
  }
}

export const Team = MultiAgent;

export interface MultiAgentRunOptions extends AgentExecutionOptions {
  blackboard?: Record<string, any>;
  coordinatorAgent?: { run: (input: string, opts?: AgentExecutionOptions) => Promise<AgentRunResult> };
  logger?: AgentLogger;
}

export function validateMultiAgentSpec(spec: MultiAgentSpec): void {
  const keys = Object.keys(spec.agents || {});
  if (keys.length === 0) {
    throw new Error("[Liate MultiAgent Error]: MultiAgent team must define at least one member in 'agents'.");
  }
  const keySet = new Set(keys);
  if (spec.entry && !keySet.has(spec.entry)) {
    throw new Error(`[Liate MultiAgent Error]: Entry agent '${spec.entry}' does not exist in 'agents'.`);
  }
  if (spec.order) {
    for (const k of spec.order) {
      if (!keySet.has(k)) {
        throw new Error(`[Liate MultiAgent Error]: Member '${k}' in 'order' does not exist in 'agents'.`);
      }
    }
  }
  if (spec.mode === "handoff" && spec.entry && !keySet.has(spec.entry)) {
    throw new Error(`[Liate MultiAgent Error]: Handoff entry '${spec.entry}' does not exist in 'agents'.`);
  }
  if (spec.mode === "supervisor" && typeof spec.supervisor === "string" && !/^https?:\/\//i.test(spec.supervisor) && !keySet.has(spec.supervisor)) {
    throw new Error(`[Liate MultiAgent Error]: Supervisor key '${spec.supervisor}' does not exist in 'agents'.`);
  }
  if (typeof spec.synthesizer === "string" && !/^https?:\/\//i.test(spec.synthesizer) && !keySet.has(spec.synthesizer)) {
    throw new Error(`[Liate MultiAgent Error]: Synthesizer key '${spec.synthesizer}' does not exist in 'agents'.`);
  }
  if (typeof spec.moderator === "string" && !/^https?:\/\//i.test(spec.moderator) && !keySet.has(spec.moderator)) {
    throw new Error(`[Liate MultiAgent Error]: Moderator key '${spec.moderator}' does not exist in 'agents'.`);
  }
}

async function resolveExecutableTarget(
  raw: MultiAgentTarget,
  memberKey: string,
  agentsMap: Record<string, MultiAgentTarget>
): Promise<MultiAgentTarget> {
  if (typeof raw === "string" && raw in agentsMap) {
    return agentsMap[raw];
  }
  return raw;
}

async function invokeMember(
  memberKey: string,
  rawTarget: MultiAgentTarget,
  prompt: string,
  callCtx: MultiAgentMemberCallContext,
  extraTools: AgentTool[] = [],
  options?: MultiAgentRunOptions,
  bypassMemberOrchestration = false
): Promise<{
  text: string;
  data?: any;
  model: string;
  durationMs: number;
  handoffTo?: string;
  handoffReason?: string;
  statePatch?: Record<string, any>;
}> {
  const started = Date.now();
  const resolved = resolveMemberTarget(rawTarget, memberKey);

  if (resolved.kind === "fn") {
    const out = await resolved.target(prompt, callCtx);
    const durationMs = Date.now() - started;
    if (out === undefined || out === null) {
      return { text: "", model: "fn", durationMs };
    }
    if (typeof out === "string") {
      return { text: out, model: "fn", durationMs };
    }
    if (typeof out === "object") {
      const text = typeof out.text === "string" ? out.text : JSON.stringify(out);
      const statePatch = out.state && typeof out.state === "object" ? out.state : undefined;
      return {
        text,
        data: "data" in out ? out.data : out,
        model: typeof out.model === "string" ? out.model : "fn",
        durationMs,
        handoffTo: out.handoffTo,
        handoffReason: out.reason,
        statePatch
      };
    }
    return { text: String(out), model: "fn", durationMs };
  }

  if (resolved.kind === "a2a") {
    const client = new A2AClient(resolved.target);
    const res = await client.sendMessage(prompt, {
      sessionId: options?.runId ? `team_${options.runId}_${memberKey}` : `team_${memberKey}`
    });
    const text =
      res.status?.message?.parts
        ?.filter((p) => p.kind === "text")
        .map((p) => p.text)
        .join("\n") ||
      res.artifacts?.[0]?.parts
        ?.filter((p): p is { kind: "text"; text: string } => p.kind === "text")
        .map((p) => p.text)
        .join("\n") ||
      "";
    return { text, data: res.artifacts, model: `a2a:${resolved.target}`, durationMs: Date.now() - started };
  }

  let runnerObj = resolved.target;
  if (resolved.kind === "spec") {
    const { liate } = await import("@/core/om");
    runnerObj = liate.from(resolved.target);
  }

  const contextPayload = {
    teamMode: callCtx.mode,
    memberKey,
    round: callCtx.round,
    blackboard: callCtx.blackboard.state
  };

  const {
    coordinatorAgent: _c,
    blackboard: _b,
    stream: _s,
    onToken: _ot,
    onReasoningToken: _ort,
    ...safeOpts
  } = options || {};
  const mergedTools = [...(safeOpts.tools || []), ...extraTools];
  const res: AgentRunResult = await runnerObj.run(prompt, {
    ...safeOpts,
    stream: false,
    tools: mergedTools.length > 0 ? mergedTools : undefined,
    context: contextPayload,
    bypassDAG: bypassMemberOrchestration,
    bypassGraph: bypassMemberOrchestration,
    bypassWorkflow: bypassMemberOrchestration,
    bypassPlan: bypassMemberOrchestration,
    bypassTeam: true
  });

  const statePatch =
    res.data && typeof res.data === "object" && res.data.state && typeof res.data.state === "object"
      ? res.data.state
      : undefined;

  return {
    text: res.text,
    data: res.data,
    model: res.model,
    durationMs: Date.now() - started,
    handoffTo: (res.data as any)?.handoffTo,
    handoffReason: (res.data as any)?.reason,
    statePatch
  };
}

export class MultiAgentRunner {
  public static async execute(
    input: MultiAgent | MultiAgentSpec,
    prompt: string,
    options?: MultiAgentRunOptions
  ): Promise<MultiAgentResult> {
    const started = Date.now();
    const rawSpec = input as MultiAgentSpec & {
      _rawAgents?: Record<string, MultiAgentTarget>;
      _rawSupervisor?: MultiAgentTarget | string;
      _rawModerator?: MultiAgentTarget | string;
      _rawSynthesizer?: MultiAgentTarget | string;
    };
    const spec =
      input && typeof (input as any).toRuntimeSpec === "function"
        ? (input as any).toRuntimeSpec()
        : rawSpec;
    validateMultiAgentSpec(spec);

    const rawAgents: Record<string, MultiAgentTarget> = {
      ...(spec._rawAgents || spec.agents)
    };
    const memberKeys = spec.order && spec.order.length > 0 ? [...spec.order] : Object.keys(rawAgents);
    const mode: MultiAgentMode = spec.mode;
    const maxTurns = Math.max(1, spec.maxTurns ?? 10);
    const maxHandoffs = Math.max(1, spec.maxHandoffs ?? 8);
    const maxRounds = Math.max(1, spec.maxRounds ?? 2);
    const logger = options?.logger;
    const teamName = spec.name || "multi-agent-team";

    const blackboard: { state: Record<string, any>; messages: BlackboardMessage[] } = {
      state: { ...(spec.blackboard || {}), ...(options?.blackboard || {}) },
      messages: []
    };
    const turns: MultiAgentTurn[] = [];
    const agentSteps: AgentStep[] = [];
    const handoffChain: string[] = [];
    const agentOutputs: Record<string, { text: string; data?: any; model: string; durationMs: number }> = {};

    const recordTurn = (
      agentKey: string,
      role: string,
      turnInput: string,
      output: { text: string; data?: any; model: string; durationMs: number },
      round: number,
      handoffTo?: string
    ) => {
      const msg: BlackboardMessage = {
        from: agentKey,
        ...(handoffTo ? { to: handoffTo } : {}),
        round,
        content: output.text,
        ...(handoffTo ? { handoffTo } : {}),
        timestamp: new Date().toISOString()
      };
      blackboard.messages.push(msg);
      agentOutputs[agentKey] = {
        text: output.text,
        data: output.data,
        model: output.model,
        durationMs: output.durationMs
      };
      turns.push({
        agent: agentKey,
        role,
        input: turnInput,
        output: output.text,
        data: output.data,
        model: output.model,
        durationMs: output.durationMs,
        round,
        ...(handoffTo ? { handoffTo } : {})
      });
      agentSteps.push({
        step: agentSteps.length + 1,
        thought: `[${mode}] ${agentKey} (${role})${handoffTo ? ` -> handoff:${handoffTo}` : ""}`,
        output: output.text,
        timestamp: Date.now()
      });
      logger?.info(teamName, handoffTo ? "team.handoff" : "team.turn", {
        mode,
        agent: agentKey,
        role,
        round,
        ...(handoffTo ? { handoffTo } : {})
      }, { runId: options?.runId, durationMs: output.durationMs });
    };

    const buildCallCtx = (memberKey: string, round: number): MultiAgentMemberCallContext => ({
      memberKey,
      mode,
      goal: prompt,
      round,
      blackboard: { state: blackboard.state, messages: [...blackboard.messages] },
      outputs: { ...agentOutputs },
      options
    });

    const finalize = (finalText: string, finalData: any, model: string): MultiAgentResult => {
      const durationMs = Date.now() - started;
      logger?.info(teamName, "team.end", {
        mode,
        totalTurns: turns.length,
        handoffChain,
        finishReason: "stop"
      }, { runId: options?.runId, durationMs });
      return {
        text: finalText,
        data: finalData,
        steps: agentSteps,
        totalSteps: agentSteps.length,
        model,
        durationMs,
        finishReason: "stop",
        mode,
        turns,
        handoffChain,
        blackboard,
        agentOutputs
      };
    };

    logger?.info(teamName, "team.start", {
      mode,
      members: memberKeys,
      entry: spec.entry
    }, { runId: options?.runId });

    try {
      // 1. PIPELINE MODE: Deterministic sequential handoff across heterogeneous agents
      if (mode === "pipeline") {
        let prevText = prompt;
        let lastModel = "pipeline";
        let lastData: any = undefined;
        for (let idx = 0; idx < memberKeys.length; idx++) {
          const key = memberKeys[idx];
          const meta = spec.roles?.[key];
          const memberPrompt =
            idx === 0
              ? prompt
              : `${prompt}\n\n${formatBlackboardContext(blackboard, { "Previous Agent Output": prevText })}`;
          const out = await invokeMember(key, rawAgents[key], memberPrompt, buildCallCtx(key, idx + 1), [], options);
          if (out.statePatch) Object.assign(blackboard.state, out.statePatch);
          recordTurn(key, meta?.role || "pipeline-stage", memberPrompt, out, idx + 1);
          prevText = out.text;
          lastModel = out.model;
          lastData = out.data;
        }
        return finalize(prevText, lastData ?? blackboard.state, lastModel);
      }

      // 2. BROADCAST MODE: Concurrent fan-out across specialists + optional synthesizer
      if (mode === "broadcast") {
        const chunkSize = spec.maxConcurrency && spec.maxConcurrency > 0 ? spec.maxConcurrency : memberKeys.length;
        for (let offset = 0; offset < memberKeys.length; offset += chunkSize) {
          const batch = memberKeys.slice(offset, offset + chunkSize);
          const batchPrompt =
            Object.keys(blackboard.state).length > 0
              ? `${prompt}\n\n${formatBlackboardContext(blackboard)}`
              : prompt;
          const results = await Promise.all(
            batch.map(async (key) => {
              const out = await invokeMember(key, rawAgents[key], batchPrompt, buildCallCtx(key, 1), [], options);
              return { key, out };
            })
          );
          for (const { key, out } of results) {
            if (out.statePatch) Object.assign(blackboard.state, out.statePatch);
            recordTurn(key, spec.roles?.[key]?.role || "specialist", batchPrompt, out, 1);
          }
        }

        const outputsSummary = Object.fromEntries(
          Object.entries(agentOutputs).map(([k, v]) => [k, v.text])
        );
        const rawSynthBroadcast = (spec as any)._rawSynthesizer !== undefined ? (spec as any)._rawSynthesizer : spec.synthesizer;
        if (rawSynthBroadcast !== undefined) {
          const synthTarget = await resolveExecutableTarget(
            rawSynthBroadcast as MultiAgentTarget,
            "synthesizer",
            rawAgents
          );
          const synthPrompt =
            `Synthesize the specialist team responses into one final answer for the user goal.\n\n` +
            `Goal: ${prompt}\n\n` +
            `Specialist Outputs:\n${JSON.stringify(outputsSummary, null, 2)}` +
            (Object.keys(blackboard.state).length > 0
              ? `\n\nBlackboard State:\n${JSON.stringify(blackboard.state, null, 2)}`
              : "");
          const synthOut = await invokeMember(
            typeof spec.synthesizer === "string" && spec.synthesizer in rawAgents ? spec.synthesizer : "synthesizer",
            synthTarget,
            synthPrompt,
            buildCallCtx("synthesizer", 2),
            [],
            options
          );
          if (synthOut.statePatch) Object.assign(blackboard.state, synthOut.statePatch);
          recordTurn("synthesizer", "synthesizer", synthPrompt, synthOut, 2);
          return finalize(synthOut.text, { outputs: outputsSummary, blackboard: blackboard.state }, synthOut.model);
        }

        const finalText = JSON.stringify(outputsSummary);
        return finalize(finalText, outputsSummary, `broadcast:${memberKeys.length}`);
      }

      // 3. HANDOFF MODE: Dynamic peer-to-peer control transfers with maxHandoffs loop guard
      if (mode === "handoff") {
        let currentKey = spec.entry || memberKeys[0];
        let hop = 0;
        let currentTask = prompt;

        while (true) {
          handoffChain.push(currentKey);
          let pendingHandoff: { target: string; reason: string; context?: string } | null = null;

          const peerTools: AgentTool[] = memberKeys
            .filter((k) => k !== currentKey)
            .map((peerKey) => {
              const peerRole = spec.roles?.[peerKey]?.intent || spec.roles?.[peerKey]?.role || `Specialist '${peerKey}'`;
              return {
                name: `handoff_to_${safeToolKey(peerKey)}`,
                description: `Transfer active control and context to specialist agent '${peerKey}' (${peerRole}).`,
                parameters: {
                  type: "object",
                  properties: {
                    reason: { type: "string", description: "Why this specialist should take over." },
                    context: { type: "string", description: "Focused task context for the target specialist." },
                    statePatch: { type: "object", description: "Optional key/value updates for shared blackboard state." }
                  },
                  required: ["reason"]
                },
                execute: async (args) => {
                  if (pendingHandoff) {
                    return `Already handing off to '${pendingHandoff.target}'. Finish turn cleanly.`;
                  }
                  if (args.statePatch && typeof args.statePatch === "object") {
                    Object.assign(blackboard.state, args.statePatch);
                  }
                  pendingHandoff = {
                    target: peerKey,
                    reason: String(args.reason || "specialist handoff"),
                    context: typeof args.context === "string" ? args.context : undefined
                  };
                  return `Handoff accepted -> '${peerKey}'. Stop calling tools and summarize handoff.`;
                }
              };
            });

          const effectivePrompt =
            hop === 0
              ? currentTask
              : `${prompt}\n\n${formatBlackboardContext(blackboard, { "Handoff Task": currentTask })}`;

          const out = await invokeMember(
            currentKey,
            rawAgents[currentKey],
            effectivePrompt,
            buildCallCtx(currentKey, hop + 1),
            peerTools,
            options
          );
          if (out.statePatch) Object.assign(blackboard.state, out.statePatch);

          const handoffTarget: string | undefined = pendingHandoff
            ? (pendingHandoff as any).target
            : out.handoffTo;
          const handoffReason: string | undefined = pendingHandoff
            ? (pendingHandoff as any).reason
            : out.handoffReason;
          const handoffContext: string | undefined = pendingHandoff
            ? (pendingHandoff as any).context
            : undefined;

          if (handoffTarget && !(handoffTarget in rawAgents)) {
            throw new Error(
              `[Liate MultiAgent Error]: Agent '${currentKey}' attempted handoff to unknown agent '${handoffTarget}'. Available: ${memberKeys.join(", ")}.`
            );
          }

          recordTurn(
            currentKey,
            spec.roles?.[currentKey]?.role || "specialist",
            effectivePrompt,
            out,
            hop + 1,
            handoffTarget
          );

          if (!handoffTarget) {
            return finalize(out.text, out.data ?? blackboard.state, out.model);
          }

          hop += 1;
          if (hop > maxHandoffs) {
            throw new Error(
              `[Liate MultiAgent Error]: Multi-agent handoff exceeded maxHandoffs (${maxHandoffs}). Chain: ${[...handoffChain, handoffTarget].join(" -> ")}.`
            );
          }

          currentTask = handoffContext || handoffReason || out.text || prompt;
          currentKey = handoffTarget;
        }
      }

      // 4. SWARM MODE: Round-robin or moderator-driven shared blackboard collaboration
      if (mode === "swarm") {
        let lastOut: { text: string; data?: any; model: string } = { text: "", model: "swarm" };

        const rawMod = (spec as any)._rawModerator !== undefined ? (spec as any)._rawModerator : spec.moderator;
        if (spec.strategy === "moderator" && rawMod !== undefined) {
          const modTarget = await resolveExecutableTarget(rawMod as MultiAgentTarget, "moderator", rawAgents);
          const speakerPool = memberKeys.filter((k) => k !== spec.moderator);
          for (let turn = 1; turn <= maxTurns; turn++) {
            const modPrompt =
              `You are coordinating a multi-agent swarm. Select the next specialist from [${speakerPool.join(", ")}] ` +
              `or set done=true with a finalAnswer.\nRespond strictly in JSON: {"next":"<key>","instruction":"<task>","done":false,"finalAnswer":""}.\n\n` +
              `Goal: ${prompt}\n\n${formatBlackboardContext(blackboard)}`;
            const modOut = await invokeMember(
              "moderator",
              modTarget,
              modPrompt,
              buildCallCtx("moderator", turn),
              [],
              options
            );

            let decision: any = modOut.data;
            if (!decision || typeof decision !== "object" || (!("next" in decision) && !("done" in decision))) {
              try {
                const cleaned = modOut.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
                decision = JSON.parse(cleaned);
              } catch {
                throw new Error(`[Liate MultiAgent Error]: Swarm moderator returned invalid JSON decision: ${modOut.text.slice(0, 150)}`);
              }
            }

            if (decision.done) {
              const answer = String(decision.finalAnswer || lastOut.text || modOut.text);
              recordTurn("moderator", "moderator", modPrompt, { ...modOut, text: answer }, turn);
              return finalize(answer, blackboard.state, modOut.model);
            }

            const chosen = String(decision.next || "");
            if (!chosen || !(chosen in rawAgents)) {
              throw new Error(
                `[Liate MultiAgent Error]: Swarm moderator selected unknown agent '${chosen}'. Available: ${speakerPool.join(", ")}.`
              );
            }
            const task = String(decision.instruction || prompt);
            recordTurn("moderator", "moderator", modPrompt, modOut, turn, chosen);
            handoffChain.push(chosen);

            const memberOut = await invokeMember(
              chosen,
              rawAgents[chosen],
              `${task}\n\n${formatBlackboardContext(blackboard)}`,
              buildCallCtx(chosen, turn),
              [],
              options
            );
            if (memberOut.statePatch) Object.assign(blackboard.state, memberOut.statePatch);
            recordTurn(chosen, spec.roles?.[chosen]?.role || "swarm-member", task, memberOut, turn);
            lastOut = memberOut;
          }
          throw new Error(`[Liate MultiAgent Error]: Swarm moderator exceeded maxTurns (${maxTurns}) without reaching done.`);
        }

        let turnCount = 0;
        let consensusReached = false;
        for (let round = 1; round <= maxRounds && !consensusReached; round++) {
          for (const key of memberKeys) {
            turnCount += 1;
            if (turnCount > maxTurns) {
              throw new Error(`[Liate MultiAgent Error]: Swarm exceeded maxTurns (${maxTurns}).`);
            }
            const swarmPrompt =
              `Goal: ${prompt}\nRound: ${round}/${maxRounds}\nYour role: ${key}` +
              (blackboard.messages.length > 0 || Object.keys(blackboard.state).length > 0
                ? `\n\n${formatBlackboardContext(blackboard)}`
                : "");
            const out = await invokeMember(key, rawAgents[key], swarmPrompt, buildCallCtx(key, round), [], options);
            if (out.statePatch) Object.assign(blackboard.state, out.statePatch);
            recordTurn(key, spec.roles?.[key]?.role || "swarm-member", swarmPrompt, out, round);
            lastOut = out;
            if (out.data && typeof out.data === "object" && out.data.consensus === true) {
              consensusReached = true;
              break;
            }
          }
        }

        const rawSwarmSynth = (spec as any)._rawSynthesizer !== undefined ? (spec as any)._rawSynthesizer : spec.synthesizer;
        if (rawSwarmSynth !== undefined) {
          const synthTarget = await resolveExecutableTarget(
            rawSwarmSynth as MultiAgentTarget,
            "synthesizer",
            rawAgents
          );
          const synthPrompt = `Synthesize the swarm discussion into a clear final response.\n\nGoal: ${prompt}\n\n${formatBlackboardContext(blackboard)}`;
          const synthOut = await invokeMember(
            typeof spec.synthesizer === "string" && spec.synthesizer in rawAgents ? spec.synthesizer : "synthesizer",
            synthTarget,
            synthPrompt,
            buildCallCtx("synthesizer", maxRounds + 1),
            [],
            options
          );
          recordTurn("synthesizer", "synthesizer", synthPrompt, synthOut, maxRounds + 1);
          return finalize(synthOut.text, blackboard.state, synthOut.model);
        }

        return finalize(lastOut.text, blackboard.state, lastOut.model);
      }

      // 5. SUPERVISOR MODE (Default): Central coordinator dynamically delegates to specialists
      let supervisorKey = "supervisor";
      const rawSup = (spec as any)._rawSupervisor !== undefined ? (spec as any)._rawSupervisor : spec.supervisor;
      let supervisorTarget: MultiAgentTarget | undefined = rawSup !== undefined
        ? await resolveExecutableTarget(rawSup as MultiAgentTarget, "supervisor", rawAgents)
        : options?.coordinatorAgent;
      if (!supervisorTarget) {
        const firstKey = memberKeys[0];
        supervisorKey = firstKey;
        supervisorTarget = rawAgents[firstKey];
      } else if (typeof spec.supervisor === "string" && spec.supervisor in rawAgents) {
        supervisorKey = spec.supervisor;
      }

      const specialistKeys = memberKeys.filter((k) => k !== supervisorKey);
      if (specialistKeys.length === 0) {
        throw new Error(
          "[Liate MultiAgent Error]: Supervisor mode requires at least one specialist member distinct from the supervisor."
        );
      }

      let delegationsUsed = 0;
      const delegationTools: AgentTool[] = specialistKeys.map((specKey) => {
        const roleMeta = spec.roles?.[specKey];
        return {
          name: `delegate_to_${safeToolKey(specKey)}`,
          description: `Delegate a subtask to specialist agent '${specKey}' (${roleMeta?.intent || roleMeta?.role || "Specialist"}).`,
          parameters: {
            type: "object",
            properties: {
              task: { type: "string", description: `Specific task or prompt for '${specKey}'.` },
              statePatch: { type: "object", description: "Optional shared blackboard updates to pass along." }
            },
            required: ["task"]
          },
          execute: async (args) => {
            delegationsUsed += 1;
            if (delegationsUsed > maxTurns) {
              throw new Error(
                `[Liate MultiAgent Error]: Supervisor exceeded maxTurns (${maxTurns}) delegation budget.`
              );
            }
            if (args.statePatch && typeof args.statePatch === "object") {
              Object.assign(blackboard.state, args.statePatch);
            }
            const task = String(args.task || prompt);
            handoffChain.push(specKey);
            const memberPrompt =
              Object.keys(blackboard.state).length > 0 || blackboard.messages.length > 0
                ? `${task}\n\n${formatBlackboardContext(blackboard)}`
                : task;
            const res = await invokeMember(
              specKey,
              rawAgents[specKey],
              memberPrompt,
              buildCallCtx(specKey, delegationsUsed),
              [],
              options
            );
            if (res.statePatch) Object.assign(blackboard.state, res.statePatch);
            recordTurn(specKey, roleMeta?.role || "specialist", task, res, delegationsUsed);
            return JSON.stringify({ agent: specKey, output: res.text, data: res.data });
          }
        };
      });

      const blackboardTool: AgentTool = {
        name: "update_blackboard",
        description: "Store shared structured facts into the team's shared blackboard state.",
        parameters: {
          type: "object",
          properties: {
            patch: { type: "object", description: "Key-value pairs to merge into blackboard.state." }
          },
          required: ["patch"]
        },
        execute: async (args) => {
          if (args.patch && typeof args.patch === "object") {
            Object.assign(blackboard.state, args.patch);
          }
          return JSON.stringify({ ok: true, blackboard: blackboard.state });
        }
      };

      const teamRosterDesc = specialistKeys
        .map((k) => `- ${k}: ${spec.roles?.[k]?.intent || spec.roles?.[k]?.role || "Specialist agent"}`)
        .join("\n");
      const supervisorPrompt =
        `You are supervising a specialist multi-agent team.\n` +
        `Available specialists (call via delegate_to_<name>):\n${teamRosterDesc}\n\n` +
        `Task: ${prompt}`;

      const supOut = await invokeMember(
        supervisorKey,
        supervisorTarget,
        supervisorPrompt,
        buildCallCtx(supervisorKey, 0),
        [...delegationTools, blackboardTool],
        options,
        true
      );
      if (supOut.statePatch) Object.assign(blackboard.state, supOut.statePatch);
      recordTurn(supervisorKey, "supervisor", supervisorPrompt, supOut, 0);
      return finalize(supOut.text, supOut.data ?? blackboard.state, supOut.model);
    } catch (err: any) {
      logger?.error(teamName, "team.error", { mode, error: err?.message || String(err) }, {
        runId: options?.runId,
        durationMs: Date.now() - started,
        message: err?.message
      });
      throw err;
    }
  }
}
