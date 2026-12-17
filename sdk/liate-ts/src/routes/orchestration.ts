import { Hono } from "hono";
import { getFlowsSnapshot, getOrLoadAgent, sharedScheduler } from "@/runtime/state";

export const orchestrationRouter = new Hono();

orchestrationRouter.get("/cron", async (c) => {
  const jobs = await sharedScheduler.listJobs();
  return c.json({ success: true, count: jobs.length, jobs });
});

function createDurableResumeHandler(kind: "workflow" | "dag" | "graph") {
  const label = kind === "workflow" ? "Workflow" : (kind === "dag" ? "DAG" : "Graph");
  return async (c: any) => {
    try {
      const body = await c.req.json();
      const { runId, spec, path, keys } = body;
      if (!runId || typeof runId !== "string") {
        return c.json({ error: "Missing required field: runId (string)" }, 400);
      }
      const agent = await getOrLoadAgent(spec, path, keys);
      const result = kind === "workflow"
        ? await agent.resumeWorkflow(runId, body.options)
        : kind === "dag"
          ? await agent.resumeDAG(runId, body.options)
          : await agent.resumeGraph(runId, body.options);
      return c.json(result);
    } catch (err: any) {
      return c.json({ error: err?.message || `${label} resume failed` }, 500);
    }
  };
}

orchestrationRouter.post("/workflow/resume", createDurableResumeHandler("workflow"));
orchestrationRouter.post("/dag/resume", createDurableResumeHandler("dag"));
orchestrationRouter.post("/graph/resume", createDurableResumeHandler("graph"));

orchestrationRouter.post("/plan", async (c) => {
  try {
    const body = await c.req.json<Record<string, any>>();
    const input = body.input || body.goal || body.prompt;
    if (!input || typeof input !== "string") {
      return c.json({ error: "Missing required field: input (string)" }, 400);
    }
    const agent = await getOrLoadAgent(body.spec || body.module, body.path, body.keys);
    const plan = await agent.plan(input, body.options);
    return c.json({ success: true, plan: plan.toJSON() });
  } catch (err: any) {
    return c.json({ error: err?.message || "Plan generation failed" }, 500);
  }
});

orchestrationRouter.get("/flows/data", async (c) => {
  try {
    const path = c.req.query("path") || undefined;
    const data = await getFlowsSnapshot(path);
    return c.json({ success: true, ...data });
  } catch (err: any) {
    return c.json({ error: err?.message || "Failed to inspect orchestration flows" }, 500);
  }
});
