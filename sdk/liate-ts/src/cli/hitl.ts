import type { Interface as ReadlineInterface } from "node:readline/promises";
import type { liate } from "@/core/om";
import type { AgentExecutionOptions, AgentRunResult } from "@/layers/agent/types";
import { redactLogData } from "@/layers/environment/logs";
import { PLAN_APPROVAL_TOOL } from "@/layers/agent/orchestration/plan";

/**
 * Renders a paused HITL checkpoint in the terminal and interactively collects
 * Approve / Edit JSON Args / Reject decisions to resume execution in-place.
 */
export async function resolveInteractiveHitl(
  agent: liate,
  initialResult: AgentRunResult,
  rl: ReadlineInterface,
  options: AgentExecutionOptions = {}
): Promise<AgentRunResult> {
  let current = initialResult;

  while (current.finishReason === "paused_for_approval" && current.checkpointId) {
    const checkpointId = current.checkpointId;
    const pendingCalls = current.pendingApproval?.toolCalls || [];
    const logger = await agent.getLogger();
    const runner = await agent.getRunner();
    const store = await agent.getCheckpointStore(options);
    const snap = store.get(checkpointId);

    console.log("\n============================================================");
    console.log(`[HITL Approval Required] Checkpoint: ${checkpointId}`);
    console.log(`Agent: ${runner.name} | Step: ${current.pendingApproval?.step ?? snap?.step ?? "?"}`);
    console.log("------------------------------------------------------------");

    for (let i = 0; i < pendingCalls.length; i++) {
      const tc = pendingCalls[i]!;
      const redactedArgs = redactLogData(tc.arguments || {});
      const label = tc.name === PLAN_APPROVAL_TOOL ? "PLAN APPROVAL" : `Tool #${i + 1}: ${tc.name}`;
      console.log(`${label} (id: ${tc.id})`);
      console.log(JSON.stringify(redactedArgs, null, 2));
    }
    console.log("------------------------------------------------------------");
    console.log("Actions: [a] Approve  [e] Edit JSON args  [r] Reject  [q] Keep paused");

    const choiceRaw = (await rl.question("hitl decision [a/e/r/q] > ")).trim().toLowerCase();

    if (choiceRaw === "q" || choiceRaw === "quit" || choiceRaw === "skip") {
      console.log(`\n[HITL] Left checkpoint '${checkpointId}' paused. Resume later with:\n  liate resume ${checkpointId} --approve\n`);
      return current;
    }

    let approved = true;
    let reason: string | undefined;
    let updatedArgs: Record<string, Record<string, any>> | undefined;

    if (choiceRaw === "r" || choiceRaw === "reject" || choiceRaw === "deny" || choiceRaw === "n") {
      approved = false;
      const reasonInput = (await rl.question("rejection reason (optional) > ")).trim();
      reason = reasonInput || undefined;
    } else if (choiceRaw === "e" || choiceRaw === "edit") {
      updatedArgs = {};
      for (const tc of pendingCalls) {
        while (true) {
          const rawJson = (
            await rl.question(`JSON args for '${tc.name}' (Enter to keep current) > `)
          ).trim();
          if (!rawJson) {
            break;
          }
          try {
            const parsed = JSON.parse(rawJson);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              console.error("[HITL] Edited args must be a valid JSON object.");
              continue;
            }
            updatedArgs[tc.id] = parsed;
            updatedArgs[tc.name] = parsed;
            break;
          } catch (err: any) {
            console.error(`[HITL] Invalid JSON: ${err?.message || err}`);
          }
        }
      }
      if (Object.keys(updatedArgs).length === 0) {
        updatedArgs = undefined;
      }
    } else if (choiceRaw !== "" && choiceRaw !== "a" && choiceRaw !== "approve" && choiceRaw !== "y" && choiceRaw !== "yes") {
      console.log(`[HITL] Unrecognized choice '${choiceRaw}'. Leaving checkpoint paused.`);
      return current;
    }

    let streamedChars = 0;
    const resumeOpts: AgentExecutionOptions = {
      ...options,
      logger,
      stream: options.stream ?? true,
      onToken: (chunk: string) => {
        if (streamedChars === 0) process.stdout.write("\n");
        streamedChars += chunk.length;
        process.stdout.write(chunk);
      }
    };

    current = await agent.resume(checkpointId, { approved, reason, updatedArgs }, resumeOpts);

    if (current.thought) {
      console.log(`\n\n[Reasoning]:\n${current.thought}`);
    }
    if (streamedChars === 0) {
      console.log(`\n${current.text}\n`);
    } else {
      console.log("\n");
    }
  }

  return current;
}
