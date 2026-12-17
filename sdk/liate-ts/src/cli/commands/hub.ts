import { listLocalHubAgents } from "@/cli/resolver";

export function runHubCommand(): void {
  const agents = listLocalHubAgents();
  if (agents.length === 0) {
    console.log("[Liate Hub] No local hub agents found in hub/agents.");
    process.exit(0);
  }

  console.log(`\nLiate Hub — Local Agent Templates (${agents.length} available):\n`);
  for (const a of agents) {
    console.log(`  • ${a.id.padEnd(16)} [${a.model}]`);
    console.log(`    ${a.intent}\n`);
  }
  console.log(`To run a hub agent:\n  liate run ${agents[0].id} "<prompt>"\n`);
}
