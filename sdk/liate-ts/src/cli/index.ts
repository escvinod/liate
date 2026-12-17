#!/usr/bin/env node
// src/cli/index.ts
// Unified Developer CLI Router

import { resolveAgent } from "@/cli/resolver";
import { generateAumJsonSchema, generateOpenApiSpec } from "@/core/schema";
import { formatVersionBanner, getVersionInfo, VERSION } from "@/core/version";
import { EnvironmentResolver } from "@/layers/environment/resolver";
import {
  runOrchestrationResumeCommand,
  runPlanCommand,
  runResumeCommand,
  runRunCommand
} from "@/cli/commands/execution";
import { runCreateCommand } from "@/cli/commands/create";
import { runSkillsCommand } from "@/cli/commands/skills";
import { runEnvCommand } from "@/cli/commands/env";
import { runHubCommand } from "@/cli/commands/hub";
import { runLogsCommand } from "@/cli/commands/logs";

function printHelp(): void {
  console.log(`
LIATE — Runtime for Object-Oriented Agents. (v${VERSION}) [C++23 + Rust · TypeScript SDK]
Build Once, Run Anywhere — A Class is an Agent · L·I·A·T·E

Usage:
  liate <command> [options]

Commands:
  run [file] <prompt> [-i]             Execute an agent with a single prompt (--interactive HITL)
  console [file]                       Launch interactive live agent console (/logs, /hitl, /plan)
  resume [file] <chkId> [opts]         Resume paused HITL checkpoint (--approve | --reject)
  plan [file] <goal>                   Generate and inspect a Plan without running it
  workflow resume [file] <runId>       Resume a durable SQLite workflow run
  dag resume [file] <runId>            Resume a durable SQLite DAG run
  graph resume [file] <runId>          Resume a durable SQLite state graph run
  chat [file]                          Start an interactive multi-turn REPL chat & HITL session
  serve [file] [--port]                Start the Hono HTTP/SSE backend server (/run, /openapi.json, /schema)
  create <name> [opts]                 Create a new Liate agent project (--model <p/m>, --provider <p>, --py, --short)
  skills <cmd> [arg]                   Manage skills.sh skills (find, add, update)
  env <set|list|rm>                    Manage local .env.local secrets safely
  logs [agent] [opts]                  Inspect redacted Layer [E] agent logs (--follow, --run, --level, --json, --clear)
  schema [--openapi] [--out <file>]    Print or write AUM JSON Schema or OpenAPI 3.1 JSON
  hub                                  List available local hub agent templates

Options:
  -v, --version          Show Liate version
  -h, --help             Show help documentation

Examples:
  liate run "What is the capital of India?"
  liate run agent.ts "Evaluate mandate policy"
  liate console agent.ts
  liate serve --port 7071
`);
}

async function main(): Promise<void> {
  EnvironmentResolver.loadEnv();

  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || command === "-h" || command === "--help" || command === "help") {
    printHelp();
    process.exit(0);
  }

  if (command === "-v" || command === "--version" || command === "version") {
    if (args.includes("--json")) {
      console.log(JSON.stringify(getVersionInfo(), null, 2));
    } else {
      console.log(formatVersionBanner(true));
    }
    process.exit(0);
  }

  if (command === "run") return runRunCommand(args);
  if (command === "resume") return runResumeCommand(args);
  if (command === "plan") return runPlanCommand(args);
  if (command === "workflow" || command === "dag" || command === "graph") {
    return runOrchestrationResumeCommand(command, args);
  }

  if (command === "chat" || command === "console") {
    const fileCandidate = args[1];
    const { agent, sourcePath, sourceType } = await resolveAgent(fileCandidate);
    const { runInteractiveConsole } = await import("@/cli/console");
    await runInteractiveConsole(agent, {
      fileCandidate,
      sourcePath,
      sourceType,
      modeLabel: command === "console" ? "console" : "chat"
    });
    return;
  }

  if (command === "serve") {
    let port = 7071;
    const portFlagIndex = args.indexOf("--port");
    if (portFlagIndex !== -1 && args[portFlagIndex + 1]) {
      const parsedPort = Number(args[portFlagIndex + 1]);
      if (!isNaN(parsedPort) && parsedPort > 0) {
        port = parsedPort;
      }
    }
    process.env.PORT = String(port);
    console.log(`[Liate] Booting Edge Runtime Server on port ${port} ...`);
    const { startServer } = await import("@/runtime/hono");
    startServer(port);
    return;
  }

  if (command === "create" || command === "init" || command === "new") return runCreateCommand(args);
  if (command === "skills") return runSkillsCommand(args);
  if (command === "env") return runEnvCommand(args);
  if (command === "hub") return runHubCommand();
  if (command === "logs") return runLogsCommand(args);
  if (command === "schema") {
    const outIdx = args.indexOf("--out");
    const doc = args.includes("--openapi") ? generateOpenApiSpec() : generateAumJsonSchema();
    const text = JSON.stringify(doc, null, 2) + "\n";
    if (outIdx !== -1 && args[outIdx + 1]) {
      const { writeFileSync } = await import("node:fs");
      const { resolve } = await import("node:path");
      const outFile = resolve(process.cwd(), args[outIdx + 1]);
      writeFileSync(outFile, text, "utf-8");
      console.log(`[Liate] Wrote ${args.includes("--openapi") ? "OpenAPI 3.1" : "AUM JSON"} schema -> ${outFile}`);
    } else {
      console.log(text);
    }
    return;
  }

  console.error(`Unknown command: '${command}'`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error("[Liate CLI Fatal Error]:", err.message);
  process.exit(1);
});
