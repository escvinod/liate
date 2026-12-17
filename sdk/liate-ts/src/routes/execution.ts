import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { Session } from "@/layers/integration/memory/session";
import { activeSessions, getOrLoadAgent } from "@/runtime/state";

export const executionRouter = new Hono();

const INLINE_LAYER_KEYS = [
  "L", "LLM", "llm",
  "I", "Integration", "integration",
  "A", "Agent", "agent",
  "T", "Tools", "tools",
  "E", "Environment", "environment"
] as const;

function resolveRequestSpec(body: Record<string, any>): any {
  if (body?.spec || body?.module) {
    return body.spec || body.module;
  }
  if (!body || typeof body !== "object") {
    return undefined;
  }
  const extracted: Record<string, any> = {};
  let hasLayer = false;
  for (const key of INLINE_LAYER_KEYS) {
    if (body[key] !== undefined) {
      extracted[key] = body[key];
      hasLayer = true;
    }
  }
  return hasLayer ? extracted : undefined;
}

executionRouter.post("/run", async (c) => {
  const start = Date.now();
  try {
    const body = await c.req.json<Record<string, any>>();
    const input = body.input || body.prompt;
    const spec = resolveRequestSpec(body);

    if (!input || typeof input !== "string") {
      return c.json({ success: false, error: "Missing or invalid 'input' parameter in request body" }, 400);
    }

    const runOptions = (c.env as any)?.AI
      ? { aiBinding: (c.env as any).AI, ...(body.options || {}) }
      : body.options;
    const agent = await getOrLoadAgent(spec, body.path, body.keys);
    const result = await agent.run(input, runOptions);

    return c.json({
      success: true,
      output: result.text,
      thought: result.thought,
      steps: result.steps,
      totalSteps: result.totalSteps,
      model: result.model,
      finishReason: result.finishReason,
      ...(result.checkpointId ? { checkpointId: result.checkpointId, pendingApproval: result.pendingApproval } : {}),
      ...((result as any).runId ? { runId: (result as any).runId } : {}),
      ...((result as any).plan ? { plan: (result as any).plan } : {}),
      ...((result as any).mode
        ? {
            mode: (result as any).mode,
            turns: (result as any).turns,
            handoffChain: (result as any).handoffChain,
            blackboard: (result as any).blackboard,
            agentOutputs: (result as any).agentOutputs
          }
        : {}),
      durationMs: Date.now() - start
    });
  } catch (err: any) {
    return c.json({
      success: false,
      error: err.message || "Agent execution failed",
      durationMs: Date.now() - start
    }, 500);
  }
});

executionRouter.post("/chat", async (c) => {
  const start = Date.now();
  try {
    const body = await c.req.json<Record<string, any>>();
    const message = body.message || body.input;
    const sessionId = body.sessionId || "default-session";

    if (!message || typeof message !== "string") {
      return c.json({ success: false, error: "Missing or invalid 'message' parameter in request body" }, 400);
    }

    let memory = activeSessions.get(sessionId);
    if (!memory) {
      memory = new Session(sessionId);
      activeSessions.set(sessionId, memory);
    }

    const agent = await getOrLoadAgent(resolveRequestSpec(body), body.path, body.keys);
    const runner = await agent.getRunner();
    (runner as any).memory = memory;

    const runOptions = (c.env as any)?.AI
      ? { aiBinding: (c.env as any).AI, ...(body.options || {}) }
      : body.options;
    const result = await agent.run(message, runOptions);

    return c.json({
      success: true,
      sessionId,
      reply: result.text,
      thought: result.thought,
      steps: result.totalSteps,
      durationMs: Date.now() - start
    });
  } catch (err: any) {
    return c.json({
      success: false,
      error: err.message || "Chat turn failed",
      durationMs: Date.now() - start
    }, 500);
  }
});

executionRouter.post("/stream", async (c) => {
  let body: any = {};
  try {
    body = await c.req.json();
  } catch {
    return c.json({ success: false, error: "Invalid JSON body" }, 400);
  }

  const input = body.input || body.message || body.prompt;
  if (!input || typeof input !== "string") {
    return c.json({ success: false, error: "Missing 'input' parameter" }, 400);
  }

  return streamSSE(c, async (stream) => {
    const start = Date.now();
    try {
      await stream.writeSSE({
        event: "start",
        data: JSON.stringify({ status: "started", timestamp: new Date().toISOString() })
      });

      const agent = await getOrLoadAgent(resolveRequestSpec(body), body.path, body.keys);
      const streamedSteps = new Set<number>();

      const result = await agent.run(input, {
        ...((c.env as any)?.AI ? { aiBinding: (c.env as any).AI } : {}),
        ...(body.options || {}),
        stream: true,
        onToken: async (chunk: string) => {
          await stream.writeSSE({ event: "token", data: JSON.stringify({ text: chunk }) });
        },
        onStep: async (step) => {
          streamedSteps.add(step.step);
          await stream.writeSSE({
            event: "step",
            data: JSON.stringify({
              step: step.step,
              thought: step.thought,
              toolCalls: step.toolCalls?.map((t) => t.name),
              toolResults: step.toolResults?.map((r) => ({ tool: r.toolName, result: r.result }))
            })
          });
        }
      });

      if (result.steps && result.steps.length > 0) {
        for (const step of result.steps) {
          if (streamedSteps.has(step.step)) continue;
          await stream.writeSSE({
            event: "step",
            data: JSON.stringify({
              step: step.step,
              thought: step.thought,
              toolCalls: step.toolCalls?.map((t) => t.name),
              toolResults: step.toolResults?.map((r) => ({ tool: r.toolName, result: r.result }))
            })
          });
        }
      }

      await stream.writeSSE({
        event: "message",
        data: JSON.stringify({ text: result.text, thought: result.thought })
      });

      await stream.writeSSE({
        event: "done",
        data: JSON.stringify({
          totalSteps: result.totalSteps,
          durationMs: Date.now() - start,
          model: result.model,
          finishReason: result.finishReason,
          ...(result.checkpointId ? { checkpointId: result.checkpointId, pendingApproval: result.pendingApproval } : {})
        })
      });
    } catch (err: any) {
      await stream.writeSSE({
        event: "error",
        data: JSON.stringify({ error: err.message || "Streaming failed" })
      });
    }
  });
});
