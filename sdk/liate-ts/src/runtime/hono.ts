// src/runtime/hono.ts
// OpenLiate Edge Runtime Server Bootstrapper

import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { skillsRouter } from "@/routes/skills";
import { agentsRouter } from "@/routes/agents";
import { executionRouter } from "@/routes/execution";
import { orchestrationRouter } from "@/routes/orchestration";
import { observabilityRouter } from "@/routes/observability";
import { createA2ARouter } from "@/layers/agent/a2a/server";
import {
  bootScheduledAgent,
  getOrLoadAgent,
  resolveRuntimeDurableTarget
} from "@/runtime/state";

export const app = new Hono();

// Global Middleware
app.use("*", cors());
app.use("*", logger());

// Modular Feature Routers
app.route("/skills", skillsRouter);
app.route("/", createA2ARouter({ getAgent: (spec) => getOrLoadAgent(spec) }));
app.route("/", agentsRouter);
app.route("/", executionRouter);
app.route("/", orchestrationRouter);
app.route("/", observabilityRouter);

export { resolveRuntimeDurableTarget, bootScheduledAgent };

const PORT = Number(process.env.PORT || 7071);

/**
 * Starts the HTTP server on specified port (Bun or Node)
 */
export function startServer(port: number = PORT) {
  void bootScheduledAgent();
  const banner = (activePort: number, runtime: string) =>
    `🚀 [Liate] HTTP Runtime active at http://localhost:${activePort} (${runtime}) · Health: http://localhost:${activePort}/health · OpenAPI: http://localhost:${activePort}/openapi.json · Schema: http://localhost:${activePort}/schema`;

  if (typeof Bun !== "undefined") {
    Bun.serve({
      port,
      fetch: app.fetch
    });
    console.log(banner(port, "Bun"));
  } else if (
    typeof (globalThis as any).Deno !== "undefined" &&
    typeof (globalThis as any).Deno.serve === "function"
  ) {
    (globalThis as any).Deno.serve({ port }, app.fetch);
    console.log(banner(port, "Deno"));
  } else {
    import("@hono/node-server").then(({ serve }) => {
      serve({
        fetch: app.fetch,
        port
      }, (info) => {
        console.log(banner(info.port, "Node"));
      });
    });
  }
}

const isDenoMain = typeof (globalThis as any).Deno !== "undefined" && Boolean((import.meta as any).main);
let isMainEntry = (typeof Bun !== "undefined" && Boolean(import.meta.main)) || isDenoMain;
if (!isMainEntry && typeof Bun === "undefined" && typeof (globalThis as any).Deno === "undefined" && typeof process !== "undefined" && process.argv?.[1]) {
  try {
    isMainEntry = resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
  } catch {
    isMainEntry = false;
  }
}

if (isMainEntry) {
  startServer(PORT);
}

export default {
  port: PORT,
  fetch: (request: Request, env?: any, ctx?: any) => app.fetch(request, env, ctx)
};
