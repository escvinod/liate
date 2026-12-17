import { AgentLogger, defaultAgentLogger, listLoggedAgents, type LogLevel } from "@/layers/environment/logs";
import { followAgentLogs, formatLogLine } from "@/cli/console";

const VALID_LEVELS = new Set<string>(["debug", "info", "warn", "error"]);

function parseLogLevelFlag(flag: string, rawVal: string): LogLevel {
  const val = rawVal.trim().toLowerCase();
  if (!VALID_LEVELS.has(val)) {
    throw new Error(`[Liate Logs Error]: Invalid ${flag} '${val}'. Expected one of: debug, info, warn, error.`);
  }
  return val as LogLevel;
}

function readFlagValue(args: string[], index: number, flag: string): { value?: string; nextIndex: number } {
  const cur = args[index];
  if (cur === flag) {
    const next = args[index + 1];
    if (!next) {
      throw new Error(`[Liate Logs Error]: Missing value for '${flag}'.`);
    }
    return { value: next, nextIndex: index + 1 };
  }
  if (cur.startsWith(`${flag}=`)) {
    return { value: cur.slice(flag.length + 1), nextIndex: index };
  }
  return { nextIndex: index };
}

export async function runLogsCommand(args: string[]): Promise<void> {
  let agentName: string | undefined;
  let runId: string | undefined;
  let level: LogLevel | undefined;
  let minLevel: LogLevel | undefined;
  let event: string | undefined;
  let limit: number | undefined;
  let dir: string | undefined;
  let asJson = false;
  let clearLogs = false;
  let follow = false;

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      asJson = true;
    } else if (arg === "--clear") {
      clearLogs = true;
    } else if (arg === "--follow" || arg === "-f") {
      follow = true;
    } else if (arg === "--run" || arg.startsWith("--run=")) {
      const parsed = readFlagValue(args, i, "--run");
      runId = parsed.value;
      i = parsed.nextIndex;
    } else if (arg === "--level" || arg.startsWith("--level=")) {
      const parsed = readFlagValue(args, i, "--level");
      level = parseLogLevelFlag("--level", parsed.value || "");
      i = parsed.nextIndex;
    } else if (arg === "--min-level" || arg.startsWith("--min-level=")) {
      const parsed = readFlagValue(args, i, "--min-level");
      minLevel = parseLogLevelFlag("--min-level", parsed.value || "");
      i = parsed.nextIndex;
    } else if (arg === "--event" || arg.startsWith("--event=")) {
      const parsed = readFlagValue(args, i, "--event");
      event = parsed.value;
      i = parsed.nextIndex;
    } else if (arg === "--dir" || arg.startsWith("--dir=")) {
      const parsed = readFlagValue(args, i, "--dir");
      dir = parsed.value;
      i = parsed.nextIndex;
    } else if (arg === "--limit" || arg.startsWith("--limit=")) {
      const parsed = readFlagValue(args, i, "--limit");
      const n = Number(parsed.value);
      if (!Number.isInteger(n) || n <= 0) {
        throw new Error(`[Liate Logs Error]: --limit must be a positive integer.`);
      }
      limit = n;
      i = parsed.nextIndex;
    } else if (!arg.startsWith("-") && !agentName) {
      agentName = arg;
    } else {
      throw new Error(`[Liate Logs Error]: Unknown or incomplete argument '${arg}'.`);
    }
  }

  const activeLogger = dir ? new AgentLogger(dir) : defaultAgentLogger;

  if (clearLogs) {
    activeLogger.clear(agentName);
    if (asJson) {
      console.log(JSON.stringify({ success: true, cleared: true, agentName: agentName || null }, null, 2));
    } else {
      console.log(agentName ? `[Liate Logs] Cleared logs for agent '${agentName}'.` : "[Liate Logs] Cleared all logs.");
    }
    return;
  }

  if (follow) {
    await followAgentLogs(activeLogger, {
      agentName,
      runId,
      level,
      minLevel,
      event,
      limit: limit ?? 50
    });
    return;
  }

  const entries = activeLogger.query({
    agentName,
    runId,
    level,
    minLevel,
    event,
    limit: limit ?? 50
  });
  const loggedAgents = listLoggedAgents(activeLogger);

  if (asJson) {
    console.log(JSON.stringify({
      success: true,
      count: entries.length,
      agents: loggedAgents,
      logs: entries
    }, null, 2));
    return;
  }

  if (entries.length === 0) {
    const targetLoc = activeLogger.getLogFilePath(agentName) || activeLogger.getDirectory() || ":memory:";
    console.log(`\n[Liate Logs] No matching log entries found (${targetLoc}).`);
    if (loggedAgents.length > 0) {
      console.log(`Logged agents available: ${loggedAgents.join(", ")}`);
    }
    console.log();
    return;
  }

  console.log(`\n[Liate Logs] Showing ${entries.length} entry/entries:\n`);
  for (const entry of entries) {
    console.log(formatLogLine(entry));
  }
  console.log();
}
