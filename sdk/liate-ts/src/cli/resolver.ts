// src/cli/resolver.ts
// Liate CLI Dynamic Agent Resolver & Local Hub

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolve, isAbsolute, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { AGENT_ENTRY_FILES, AGENT_SPEC_FILES, ensureLiatePackageResolution, instantiateImportedLiate, liate } from "@/core/om";

export interface ResolvedAgentTarget {
  agent: liate;
  sourcePath?: string;
  sourceType: "cpp" | "typescript" | "javascript" | "json" | "hub" | "ephemeral";
}

export interface HubAgentSummary {
  id: string;
  name: string;
  model: string;
  intent: string;
  path: string;
}

function findFirstExisting(dir: string, candidates: readonly string[]): string | undefined {
  for (const fname of candidates) {
    const candidate = join(dir, fname);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function sourceTypeForFile(filePath: string): "cpp" | "typescript" | "javascript" | "json" {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".cpp") return "cpp";
  if (ext === ".ts") return "typescript";
  if (ext === ".js" || ext === ".mjs") return "javascript";
  return "json";
}

/**
 * Lists all local agent templates available in hub/agents
 */
function resolveHubAgentsDir(): string | null {
  const cwd = process.cwd();
  const candidates = [
    resolve(cwd, "hub", "agents"),
    resolve(import.meta.dirname ?? cwd, "../../../../hub/agents")
  ];
  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  return null;
}

export function listLocalHubAgents(): HubAgentSummary[] {
  const hubDir = resolveHubAgentsDir();

  if (!hubDir) {
    return [];
  }

  const list: HubAgentSummary[] = [];
  const entries = readdirSync(hubDir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isDirectory()) {
      const agentJsonPath = findFirstExisting(join(hubDir, entry.name), AGENT_SPEC_FILES);
      if (agentJsonPath) {
        try {
          const raw = JSON.parse(readFileSync(agentJsonPath, "utf-8"));
          const rawL = raw.L ?? raw.LLM ?? raw.llm;
          const rawA = raw.A ?? raw.Agent ?? raw.agent;
          const agentName = typeof rawA === "string" ? rawA : rawA?.name;
          const agentIntent = typeof rawA === "object" ? rawA?.intent : undefined;
          list.push({
            id: entry.name,
            name: agentName || entry.name,
            model: (() => {
              if (!rawL) {
                return typeof rawA === "object" && rawA?.framework
                  ? `framework:${typeof rawA.framework === "string" ? rawA.framework : rawA.framework.type || "custom"}`
                  : "(unspecified)";
              }
              if (typeof rawL === "string") return rawL;
              // MultiModelMap: show all tags
              if (typeof rawL === "object" && !("model" in rawL)) {
                return Object.entries(rawL)
                  .map(([tag, m]) => `${tag}:${typeof m === "string" ? m : (m as any).model}`)
                  .join(" | ");
              }
              return rawL?.model || "(unspecified)";
            })(),
            intent: agentIntent || "Autonomous AI Agent",
            path: agentJsonPath
          });
        } catch (err: any) {
          console.warn(`[Liate Hub Warning]: Skipping invalid hub agent '${entry.name}': ${err?.message || err}`);
        }
      }
    }
  }

  return list;
}

/**
 * Discovers and loads an agent from an explicit file path, local hub, or current directory
 */
export async function resolveAgent(customTarget?: string): Promise<ResolvedAgentTarget> {
  const cwd = process.cwd();

  // 1. Explicit path or hub agent name passed by user
  if (customTarget && customTarget.trim().length > 0) {
    const candidatePath = isAbsolute(customTarget) ? customTarget : resolve(cwd, customTarget);

    // Check if target is a hub agent directory name (only when not an explicit path on disk)
    if (!isAbsolute(customTarget) && !existsSync(candidatePath)) {
      const hubAgentsRoot = resolveHubAgentsDir();
      const hubCandidate = hubAgentsRoot ? findFirstExisting(resolve(hubAgentsRoot, customTarget), AGENT_SPEC_FILES) : null;
      if (hubCandidate) {
        const agent = await liate.load(hubCandidate);
        return { agent, sourcePath: hubCandidate, sourceType: "hub" };
      }
    }

    // Check if candidatePath is a directory containing liate.json, agent.ts, agent.json, or agent.js
    if (existsSync(candidatePath) && statSync(candidatePath).isDirectory()) {
      const dirEntry = findFirstExisting(candidatePath, AGENT_ENTRY_FILES);
      if (dirEntry) {
        const agent = await liate.load(dirEntry);
        return { agent, sourcePath: dirEntry, sourceType: sourceTypeForFile(dirEntry) };
      }
    }

    if (existsSync(candidatePath)) {
      const ext = extname(candidatePath).toLowerCase();

      if (ext === ".json" || ext === ".cpp") {
        const agent = await liate.load(candidatePath);
        return { agent, sourcePath: candidatePath, sourceType: ext === ".cpp" ? "cpp" : "json" };
      }

      if (ext === ".ts" || ext === ".js" || ext === ".mjs") {
        await ensureLiatePackageResolution();
        const imported = await import(pathToFileURL(candidatePath).href);
        const agent = instantiateImportedLiate(imported, candidatePath);
        return { agent, sourcePath: candidatePath, sourceType: sourceTypeForFile(candidatePath) };
      }
    }
  }

  // 2. Automatic discovery in current directory: liate.json -> agent.ts -> agent.json -> agent.js
  const discovered = findFirstExisting(cwd, AGENT_ENTRY_FILES);
  if (discovered) {
    const sourceType = sourceTypeForFile(discovered);
    if (sourceType === "json" || sourceType === "cpp") {
      const agent = await liate.load(discovered);
      return { agent, sourcePath: discovered, sourceType };
    }
    await ensureLiatePackageResolution();
    const imported = await import(pathToFileURL(discovered).href);
    return { agent: instantiateImportedLiate(imported, discovered), sourcePath: discovered, sourceType };
  }

  // 3. Ephemeral agent using explicit LIATE_MODEL env var (never hardcoded)
  const envModel = process.env.LIATE_MODEL?.trim();
  if (!envModel) {
    throw new Error(
      "[Liate Error]: No liate.json / agent.ts / agent.json found and LIATE_MODEL is not set. Pass an agent file, a hub agent name (e.g. 'ollama-agent', 'openrouter-agent', 'sarvam-agent'), or set LIATE_MODEL."
    );
  }

  const ephemeralAgent = liate.from({
    llm: envModel,
    agent: { name: "liate-agent", intent: "Autonomous AI Agent" },
    environment: {}
  });

  return { agent: ephemeralAgent, sourceType: "ephemeral" };
}
