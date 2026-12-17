import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveAgent } from "@/cli/resolver";
import { resolveInteractiveHitl } from "@/cli/hitl";

export function extractFileAndRest(remaining: string[]): { fileCandidate?: string; rest: string[] } {
  if (remaining.length === 0) return { rest: [] };
  const first = remaining[0];
  const cwd = process.cwd();
  const isHubCandidate = existsSync(resolve(cwd, "hub", "agents", first));
  if (
    first.endsWith(".json") ||
    first.endsWith(".ts") ||
    first.endsWith(".js") ||
    first.endsWith(".mjs") ||
    existsSync(first) ||
    isHubCandidate
  ) {
    return { fileCandidate: first, rest: remaining.slice(1) };
  }
  return { rest: remaining };
}

export function printExecutionResult(
  result: any,
  startedAt: number,
  streamedChars: number,
  fileCandidate?: string
): void {
  const cwd = process.cwd();
  if (result.thought) {
    console.log(`\n\n[Reasoning]:\n${result.thought}`);
  }

  if (streamedChars === 0) {
    console.log(`\n${result.text}\n`);
  } else {
    console.log("\n");
  }

  if (result.finishReason === "paused_for_approval" && result.checkpointId) {
    const fileArg = fileCandidate ? `${fileCandidate} ` : "";
    console.log(`[HITL Approval Required] Checkpoint: ${result.checkpointId}`);
    if (result.pendingApproval?.toolCalls?.length) {
      console.log(`Pending: ${result.pendingApproval.toolCalls.map((t: any) => t.name).join(", ")}`);
    }
    console.log(`Resume:  liate resume ${fileArg}${result.checkpointId} --approve`);
    console.log(`Reject:  liate resume ${fileArg}${result.checkpointId} --reject --reason "..."\n`);
  }

  if (result.audioBase64) {
    const audioDir = resolve(cwd, "temp", "audio");
    if (!existsSync(audioDir)) {
      mkdirSync(audioDir, { recursive: true });
    }
    const audioPath = resolve(audioDir, "timbre_output.wav");
    writeFileSync(audioPath, Buffer.from(result.audioBase64, "base64"));
    console.log(`[Audio Saved]: file:///${audioPath.replace(/\\/g, "/")}`);
  }

  const runIdTag = result.runId ? ` | RunId: ${result.runId}` : "";
  const teamTag = result.mode
    ? ` | Team: ${result.mode}${Array.isArray(result.handoffChain) && result.handoffChain.length > 0 ? ` (${result.handoffChain.join(" -> ")})` : ""}`
    : "";
  console.log(`[Completed in ${Date.now() - startedAt}ms | Steps: ${result.totalSteps}${teamTag} | Model: ${result.model}${runIdTag}]`);
}

export async function runRunCommand(args: string[]): Promise<void> {
  const rawRemaining = args.slice(1);
  const interactive = rawRemaining.includes("-i") || rawRemaining.includes("--interactive");
  const remaining = rawRemaining.filter((a) => a !== "-i" && a !== "--interactive");
  if (remaining.length === 0) {
    console.error("Error: Missing prompt for 'liate run'.");
    console.log("Usage: liate run [file] <prompt> [--interactive]");
    process.exit(1);
  }

  const { fileCandidate, rest } = extractFileAndRest(remaining);
  const prompt = rest.join(" ").trim();
  if (!prompt) {
    console.error("Error: Prompt cannot be empty.");
    process.exit(1);
  }

  const { agent, sourcePath, sourceType } = await resolveAgent(fileCandidate);
  if (sourcePath) {
    console.log(`[Liate] Running ${sourceType} agent from ${sourcePath} ...`);
  } else {
    console.log(`[Liate] Running ephemeral agent ...`);
  }

  const start = Date.now();
  try {
    let streamedChars = 0;
    let result = await agent.run(prompt, {
      stream: true,
      onToken: (chunk: string) => {
        if (streamedChars === 0) process.stdout.write("\n");
        streamedChars += chunk.length;
        process.stdout.write(chunk);
      }
    });

    if (interactive && result.finishReason === "paused_for_approval" && result.checkpointId) {
      if (result.thought) console.log(`\n\n[Reasoning]:\n${result.thought}`);
      if (streamedChars === 0) console.log(`\n${result.text}`);
      const rl = readline.createInterface({ input, output });
      try {
        result = await resolveInteractiveHitl(agent, result, rl);
      } finally {
        rl.close();
      }
      const runIdTag = (result as any).runId ? ` | RunId: ${(result as any).runId}` : "";
      console.log(`[Completed in ${Date.now() - start}ms | Steps: ${result.totalSteps} | Model: ${result.model}${runIdTag}]`);
    } else {
      printExecutionResult(result, start, streamedChars, fileCandidate);
    }
  } catch (err: any) {
    console.error(`\n[Execution Error]: ${err.message}`);
    process.exit(1);
  } finally {
    await agent.close();
  }
}

export async function runResumeCommand(args: string[]): Promise<void> {
  const { fileCandidate, rest } = extractFileAndRest(args.slice(1));
  const positional = rest.filter((a) => !a.startsWith("-"));
  const checkpointId = positional[0];
  if (!checkpointId) {
    console.error("Usage: liate resume [file] <checkpointId> [--approve|--reject] [--reason \"...\"]");
    process.exit(1);
  }
  const rejected = rest.includes("--reject") || rest.includes("--deny");
  const reasonIdx = rest.indexOf("--reason");
  const reasonEq = rest.find((a) => a.startsWith("--reason="));
  const reason = reasonEq
    ? reasonEq.split("=").slice(1).join("=")
    : (reasonIdx !== -1 ? rest[reasonIdx + 1] : undefined);

  const { agent } = await resolveAgent(fileCandidate);
  const start = Date.now();
  try {
    const result = await agent.resume(checkpointId, { approved: !rejected, reason });
    printExecutionResult(result, start, 0, fileCandidate);
  } catch (err: any) {
    console.error(`\n[Resume Error]: ${err.message}`);
    process.exit(1);
  } finally {
    await agent.close();
  }
}

export async function runPlanCommand(args: string[]): Promise<void> {
  const { fileCandidate, rest } = extractFileAndRest(args.slice(1));
  const goal = rest.join(" ").trim();
  if (!goal) {
    console.error("Usage: liate plan [file] <goal>");
    process.exit(1);
  }
  const { agent } = await resolveAgent(fileCandidate);
  try {
    const plan = await agent.plan(goal);
    console.log(JSON.stringify(plan.toJSON(), null, 2));
  } catch (err: any) {
    console.error(`\n[Plan Error]: ${err.message}`);
    process.exit(1);
  } finally {
    await agent.close();
  }
}

export async function runOrchestrationResumeCommand(command: "workflow" | "dag" | "graph", args: string[]): Promise<void> {
  const sub = args[1];
  if (sub !== "resume") {
    console.error(`Usage: liate ${command} resume [file] <runId>`);
    process.exit(1);
  }
  const { fileCandidate, rest } = extractFileAndRest(args.slice(2));
  const runId = rest[0];
  if (!runId) {
    console.error(`Usage: liate ${command} resume [file] <runId>`);
    process.exit(1);
  }
  const { agent } = await resolveAgent(fileCandidate);
  const start = Date.now();
  try {
    const result = command === "workflow"
      ? await agent.resumeWorkflow(runId)
      : command === "dag"
        ? await agent.resumeDAG(runId)
        : await agent.resumeGraph(runId);
    printExecutionResult(result, start, 0, fileCandidate);
  } catch (err: any) {
    console.error(`\n[${command} resume Error]: ${err.message}`);
    process.exit(1);
  } finally {
    await agent.close();
  }
}
