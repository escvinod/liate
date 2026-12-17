// src/core/aum-schema.ts
// Pure Web-Standard Zod definition for the 5-layer Agent Unified Module (AUM).
// Intentionally isolated from Node/Bun orchestration runtimes so edge/WASM bundles stay zero-Node.

import { z } from "zod";

export const AUMSchema = z.object({
  $schema: z.string().optional(),
  specVersion: z.string().optional(),
  L: z.union([
    z.string().min(1, "Model definition cannot be empty"),
    z.object({
      provider: z.string().optional(),
      model: z.string(),
      temperature: z.number().optional(),
      maxTokens: z.number().optional(),
      endpoint: z.string().optional()
    }).passthrough(),
    // Named multi-model map: { default: "sarvam/sarvam-m", fast: "ollama/gemma4:e2b" }
    z.record(z.string(), z.union([
      z.string(),
      z.object({ provider: z.string().optional(), model: z.string() }).passthrough()
    ]))
  ]).optional(),
  I: z.object({
    memory: z.string().optional(),
    knowledge: z.union([z.string(), z.array(z.string()), z.record(z.string(), z.any())]).optional(),
    context: z.union([z.string(), z.record(z.string(), z.any())]).optional(),
    state: z.record(z.string(), z.any()).optional(),
    agentId: z.string().optional(),
    email: z.string().optional()
  }).passthrough().optional().default({}),
  A: z.object({
    name: z.string().min(1, "Agent name is required"),
    version: z.string().optional().default("0.0.1"),
    minLiateVersion: z.string().optional(),
    intent: z.string().optional(),
    maxSteps: z.number().optional().default(10),
    framework: z.union([
      z.string(),
      z.record(z.string(), z.any())
    ]).optional(),
    skills: z.array(z.string()).optional(),
    subAgents: z.array(z.object({
      name: z.string().min(1),
      intent: z.string().optional(),
      modelTag: z.string().optional(),
      maxSteps: z.number().optional(),
      skills: z.array(z.string()).optional()
    }).passthrough()).optional(),
    durable: z.union([z.boolean(), z.string()]).optional(),
    plan: z.union([z.boolean(), z.record(z.string(), z.any())]).optional(),
    workflow: z.array(z.record(z.string(), z.any())).optional(),
    dag: z.record(z.string(), z.any()).optional(),
    graph: z.record(z.string(), z.any()).optional(),
    team: z.record(z.string(), z.any()).optional(),
    schedule: z.union([
      z.string(),
      z.object({ cron: z.string() }).passthrough(),
      z.array(z.object({ cron: z.string() }).passthrough())
    ]).optional()
  }).passthrough(),
  T: z.union([
    z.array(z.union([z.string(), z.record(z.string(), z.any())])),
    z.record(z.string(), z.any())
  ]).optional().default([]),
  E: z.record(z.string(), z.any()).optional().default({})
});
