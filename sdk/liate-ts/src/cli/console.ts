import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import type { liate } from "@/core/om";
import type { AgentStep } from "@/layers/agent/types";
import type { AgentLogEntry, AgentLogger, LogLevel, LogQueryFilter } from "@/layers/environment/logs";
import { resolveInteractiveHitl } from "@/cli/hitl";

export function formatLogLine(entry: AgentLogEntry): string {
  const metaParts: string[] = [];
  if (entry.runId) metaParts.push(`run=${entry.runId}`);
  if (entry.durationMs !== undefined) metaParts.push(`${entry.durationMs}ms`);
  const metaStr = metaParts.length > 0 ? ` (${metaParts.join(", ")})` : "";
  const msgStr = entry.message ? `: ${entry.message}` : "";
  const head = `${entry.timestamp} [${entry.level.toUpperCase()}] [${entry.agentName}] ${entry.event}${metaStr}${msgStr}`;
  if (entry.data && Object.keys(entry.data).length > 0) {
    return `${head}\n  data=${JSON.stringify(entry.data)}`;
  }
  return head;
}

export async function followAgentLogs(
  logger: AgentLogger,
  filter: LogQueryFilter
): Promise<void> {
  const seenIds = new Set<string>();
  const initial = logger.query(filter);
  console.log(`\n[Liate Logs] Following live logs (${logger.getLogFilePath(filter.agentName) || logger.getDirectory() || ":memory:"}). Press Ctrl+C to stop.\n`);
  for (const entry of initial) {
    seenIds.add(entry.id);
    console.log(formatLogLine(entry));
  }

  await new Promise<void>((resolveStop) => {
    const interval = setInterval(() => {
      const next = logger.query({ ...filter, limit: filter.limit ?? 200 });
      for (const entry of next) {
        if (!seenIds.has(entry.id)) {
          seenIds.add(entry.id);
          console.log(formatLogLine(entry));
        }
      }
    }, 500);

    const onSignal = () => {
      clearInterval(interval);
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      resolveStop();
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  });
}

function renderStepNotice(step: AgentStep): void {
  if (step.toolCalls && step.toolCalls.length > 0) {
    const names = step.toolCalls.map((t) => t.name).join(", ");
    console.log(`\n  [Step ${step.step}] invoked tools: ${names}`);
  }
}

export interface InteractiveConsoleMeta {
  fileCandidate?: string;
  sourcePath?: string;
  sourceType?: string;
  modeLabel?: "console" | "chat";
}

/**
 * Interactive OpenLiate CLI Console & Chat session (`liate console` & `liate chat`).
 * Supports live token + step streaming, slash commands (`/logs`, `/hitl`, `/plan`, `/level`, `/clear`),
 * and inline HITL checkpoint approvals via `resolveInteractiveHitl`.
 */
export async function runInteractiveConsole(
  agent: liate,
  meta: InteractiveConsoleMeta = {}
): Promise<void> {
  const runner = await agent.getRunner();
  const label = meta.modeLabel === "chat" ? "Interactive chat" : "Live agent console";
  if (meta.sourcePath) {
    console.log(`[Liate] ${label} loaded: ${runner.name} (${runner.model}) from ${meta.sourcePath} (${meta.sourceType})`);
  } else {
    console.log(`[Liate] ${label} loaded: ${runner.name} (${runner.model})`);
  }
  console.log("Commands: /logs [n], /level <debug|info|warn|error>, /hitl, /plan <goal>, /clear, /help, /exit\n");

  const rl = readline.createInterface({ input, output });
  let minLevel: LogLevel = "info";

  try {
    while (true) {
      const userInput = await rl.question(`${runner.name} > `);
      const trimmed = userInput.trim();
      if (!trimmed) continue;

      const lower = trimmed.toLowerCase();
      if (lower === "exit" || lower === "quit" || lower === "q" || lower === "/exit" || lower === "/quit") {
        console.log("Session ended.");
        break;
      }

      if (lower === "/help") {
        console.log([
          "\nSlash Commands:",
          "  /logs [n]                  Show last N redacted log entries (default 15)",
          "  /level <debug|info|warn|error>  Set /logs minLevel filter",
          "  /hitl                      Inspect and resolve paused HITL checkpoints",
          "  /plan <goal>               Preview structured Plan JSON without running",
          "  /clear                     Clear structured logs for this agent",
          "  /exit                      Exit console\n"
        ].join("\n"));
        continue;
      }

      if (lower.startsWith("/level")) {
        const arg = trimmed.split(/\s+/)[1]?.toLowerCase();
        if (arg === "debug" || arg === "info" || arg === "warn" || arg === "error") {
          minLevel = arg;
          console.log(`[Console] Log filter minLevel set to '${minLevel}'.\n`);
        } else {
          console.log("Usage: /level <debug|info|warn|error>\n");
        }
        continue;
      }

      if (lower.startsWith("/logs")) {
        const arg = trimmed.split(/\s+/)[1];
        const limit = arg ? Math.max(1, Number(arg) || 15) : 15;
        const entries = await agent.getLogs({ minLevel, limit });
        if (entries.length === 0) {
          console.log(`\n[Liate Logs] No entries at minLevel='${minLevel}'.\n`);
        } else {
          console.log(`\n[Liate Logs] Last ${entries.length} entry/entries:`);
          for (const e of entries) console.log(formatLogLine(e));
          console.log();
        }
        continue;
      }

      if (lower === "/clear") {
        const logger = await agent.getLogger();
        logger.clear(runner.name);
        console.log(`[Console] Cleared logs for '${runner.name}'.\n`);
        continue;
      }

      if (lower.startsWith("/plan ")) {
        const goal = trimmed.slice(6).trim();
        if (!goal) {
          console.log("Usage: /plan <goal>\n");
          continue;
        }
        try {
          const p = await agent.plan(goal);
          console.log(`\n${JSON.stringify(p.toJSON(), null, 2)}\n`);
        } catch (err: any) {
          console.error(`\n[Plan Error]: ${err?.message || err}\n`);
        }
        continue;
      }

      if (lower === "/hitl") {
        const store = await agent.getCheckpointStore();
        const paused = store.list({ status: "paused" });
        if (paused.length === 0) {
          console.log("\n[HITL] No paused checkpoints.\n");
          continue;
        }
        console.log(`\n[HITL] ${paused.length} paused checkpoint(s):`);
        for (const snap of paused) {
          console.log(`  • ${snap.checkpointId} [${snap.agentName}] tools=${snap.pendingToolCalls.map((t) => t.name).join(", ")}`);
        }
        const target = paused[0]!;
        await resolveInteractiveHitl(
          agent,
          {
            text: "",
            steps: target.steps,
            totalSteps: target.steps.length,
            model: target.model,
            durationMs: 0,
            finishReason: "paused_for_approval",
            checkpointId: target.checkpointId,
            pendingApproval: {
              checkpointId: target.checkpointId,
              step: target.step,
              toolCalls: target.pendingToolCalls
            }
          },
          rl
        );
        continue;
      }

      const start = Date.now();
      try {
        let streamedChars = 0;
        let result = await agent.run(trimmed, {
          stream: true,
          onToken: (chunk: string) => {
            if (streamedChars === 0) process.stdout.write("\n");
            streamedChars += chunk.length;
            process.stdout.write(chunk);
          },
          onStep: renderStepNotice
        });

        if (result.thought) {
          console.log(`\n\n[Reasoning]:\n${result.thought}`);
        }
        if (streamedChars === 0) {
          console.log(`\n${result.text}\n`);
        } else {
          console.log("\n");
        }

        if (result.finishReason === "paused_for_approval" && result.checkpointId) {
          result = await resolveInteractiveHitl(agent, result, rl);
        }

        console.log(`[${Date.now() - start}ms | Steps: ${result.totalSteps} | Status: ${result.finishReason}]\n`);
      } catch (err: any) {
        console.error(`\n[Error]: ${err?.message || err}\n`);
      }
    }
  } finally {
    rl.close();
    await agent.close();
  }
}
