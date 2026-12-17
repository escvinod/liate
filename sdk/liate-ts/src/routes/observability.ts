import { Hono } from "hono";
import type { CheckpointSnapshot } from "@/layers/agent/checkpoint/store";
import { AgentLogger, defaultAgentLogger, listLoggedAgents, type LogLevel } from "@/layers/environment/logs";
import { EvalRunner } from "@/layers/agent/eval/runner";
import { buildEvalCasesFromSpecs } from "@/layers/agent/eval/specs";
import { getOrLoadAgent, listRuntimeCheckpoints } from "@/runtime/state";

export const observabilityRouter = new Hono();

observabilityRouter.post("/resume", async (c) => {
  try {
    const body = await c.req.json<Record<string, any>>();
    const { checkpointId, approved, reason, updatedArgs, spec, path, keys } = body;
    if (!checkpointId || typeof approved !== "boolean") {
      return c.json({ error: "Missing required fields: checkpointId (string) and approved (boolean)" }, 400);
    }

    const agent = await getOrLoadAgent(spec, path, keys);
    const result = await agent.resume(checkpointId, { approved, reason, updatedArgs }, body.options);
    return c.json(result);
  } catch (err: any) {
    return c.json({ error: err?.message || "Resume failed" }, 500);
  }
});

observabilityRouter.get("/logs", (c) => {
  try {
    const validLevels = new Set(["debug", "info", "warn", "error"]);
    const agentName = c.req.query("agent") || c.req.query("agentName") || undefined;
    const runId = c.req.query("runId") || undefined;
    const traceId = c.req.query("traceId") || undefined;
    const sessionId = c.req.query("sessionId") || undefined;
    const event = c.req.query("event") || undefined;
    const since = c.req.query("since") || undefined;
    const dir = c.req.query("dir") || undefined;
    const levelRaw = c.req.query("level")?.trim().toLowerCase();
    const minLevelRaw = c.req.query("minLevel")?.trim().toLowerCase();
    const limitRaw = c.req.query("limit");

    if (levelRaw && !validLevels.has(levelRaw)) {
      return c.json({ error: `Invalid level '${levelRaw}'. Expected: debug, info, warn, error.` }, 400);
    }
    if (minLevelRaw && !validLevels.has(minLevelRaw)) {
      return c.json({ error: `Invalid minLevel '${minLevelRaw}'. Expected: debug, info, warn, error.` }, 400);
    }

    let limit: number | undefined;
    if (limitRaw !== undefined) {
      const parsed = Number(limitRaw);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return c.json({ error: "Query param 'limit' must be a positive integer." }, 400);
      }
      limit = parsed;
    }

    const activeLogger = dir ? new AgentLogger(dir) : defaultAgentLogger;
    const logs = activeLogger.query({
      agentName,
      runId,
      traceId,
      sessionId,
      level: levelRaw as LogLevel | undefined,
      minLevel: minLevelRaw as LogLevel | undefined,
      event,
      since,
      limit: limit ?? 100
    });

    return c.json({
      success: true,
      count: logs.length,
      agents: listLoggedAgents(activeLogger),
      logs
    });
  } catch (err: any) {
    return c.json({ error: err?.message || "Failed to query logs" }, 500);
  }
});

const handleGetCheckpoints = async (c: any) => {
  try {
    const statusRaw = c.req.query("status")?.trim().toLowerCase();
    const agentName = c.req.query("agent") || c.req.query("agentName") || undefined;
    const dir = c.req.query("dir") || undefined;

    if (statusRaw && statusRaw !== "all" && !["paused", "completed", "rejected"].includes(statusRaw)) {
      return c.json({ error: `Invalid status '${statusRaw}'. Expected: paused, completed, rejected, all.` }, 400);
    }

    const statusFilter = statusRaw && statusRaw !== "all"
      ? (statusRaw as CheckpointSnapshot["status"])
      : undefined;
    const { checkpoints, pausedCount } = await listRuntimeCheckpoints(statusFilter, agentName, dir);
    return c.json({
      success: true,
      count: checkpoints.length,
      pausedCount,
      checkpoints
    });
  } catch (err: any) {
    return c.json({ error: err?.message || "Failed to list checkpoints" }, 500);
  }
};

observabilityRouter.get("/checkpoints", handleGetCheckpoints);
observabilityRouter.get("/hitl/checkpoints", handleGetCheckpoints);

observabilityRouter.post("/evals/run", async (c) => {
  try {
    const body = await c.req.json<Record<string, any>>();
    let cases;
    try {
      cases = buildEvalCasesFromSpecs(body.cases);
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || "Invalid eval cases" }, 400);
    }

    const concurrency = body.concurrency !== undefined ? Number(body.concurrency) : 1;
    const minPassRate = body.minPassRate !== undefined ? Number(body.minPassRate) : 1.0;
    if (!Number.isInteger(concurrency) || concurrency <= 0) {
      return c.json({ success: false, error: "Field 'concurrency' must be a positive integer." }, 400);
    }
    if (!Number.isFinite(minPassRate) || minPassRate < 0 || minPassRate > 1) {
      return c.json({ success: false, error: "Field 'minPassRate' must be between 0 and 1." }, 400);
    }

    const agent = await getOrLoadAgent(body.spec || body.module, body.path, body.keys);
    const runner = await agent.getRunner();
    const report = await EvalRunner.run(
      (prompt, opts) => agent.run(prompt, { ...(body.options || {}), ...(opts || {}) }),
      cases,
      {
        suiteName: typeof body.suiteName === "string" && body.suiteName.trim() ? body.suiteName.trim() : "Liate Eval Suite",
        concurrency,
        minPassRate
      }
    );

    const logger = await agent.getLogger();
    logger.info(runner.name, "eval.end", {
      suiteName: report.suiteName,
      totalCases: report.totalCases,
      passedCases: report.passedCases,
      passRate: report.passRate,
      passedThreshold: report.passedThreshold
    }, { durationMs: report.totalDurationMs });

    return c.json({
      success: true,
      report,
      markdown: EvalRunner.formatMarkdown(report)
    });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || "Eval suite failed" }, 500);
  }
});
