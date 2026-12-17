import { Hono } from "hono";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { generateAumJsonSchema, generateOpenApiSpec } from "@/core/schema";
import { getVersionInfo, VERSION } from "@/core/version";
import { LLMRouter } from "@/layers/llm/model";
import { listLocalHubAgents } from "@/cli/resolver";

export const agentsRouter = new Hono();

agentsRouter.get("/health", (c) => {
  const mem = typeof process !== "undefined" && process.memoryUsage ? process.memoryUsage() : null;
  const info = getVersionInfo();
  return c.json({
    status: "ok",
    framework: "Liate",
    version: VERSION,
    specVersion: info.specVersion,
    runtime: info.runtime,
    runtimeVersion: info.runtimeVersion,
    protocols: info.protocols,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    memory: mem ? {
      heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
      rssMb: Math.round(mem.rss / 1024 / 1024)
    } : undefined
  });
});

agentsRouter.get("/schema", (c) => c.json(generateAumJsonSchema()));

agentsRouter.get("/openapi.json", (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json(generateOpenApiSpec({ serverUrl: origin, runtimeMode: "full" }));
});

const handleGetModels = async (c: any) => {
  const provider = c.req.query("provider");
  const models = await LLMRouter.listModels(provider);
  return c.json({ object: "list", data: models });
};

agentsRouter.get("/models", handleGetModels);
agentsRouter.get("/v1/models", handleGetModels);
agentsRouter.get("/api/v1/models", handleGetModels);

const handleListHub = (c: any) => {
  const agents = listLocalHubAgents();
  return c.json({ success: true, count: agents.length, agents });
};

agentsRouter.get("/hub", handleListHub);
agentsRouter.get("/hub/agents", handleListHub);

agentsRouter.get("/hub/agents/:id", (c) => {
  const id = c.req.param("id");
  const liateHubCandidate = resolve(process.cwd(), "hub", "agents", id, "liate.json");
  const agentHubCandidate = resolve(process.cwd(), "hub", "agents", id, "agent.json");
  const hubCandidate = existsSync(liateHubCandidate) ? liateHubCandidate : agentHubCandidate;

  if (!existsSync(hubCandidate)) {
    return c.json({ success: false, error: `Hub agent '${id}' not found` }, 404);
  }

  try {
    const raw = JSON.parse(readFileSync(hubCandidate, "utf-8"));
    return c.json({ success: true, id, spec: raw });
  } catch (err: any) {
    return c.json({ success: false, error: `Failed to parse agent spec for '${id}': ${err.message}` }, 500);
  }
});
