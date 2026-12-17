import { SkillResolver } from "@/layers/agent/skills/resolver";

export async function runSkillsCommand(args: string[]): Promise<void> {
  const sub = args[1];
  const arg = args.slice(2).join(" ").trim();

  if (sub === "find" || sub === "search") {
    if (!arg) {
      console.error("Usage: liate skills find <query>");
      process.exit(1);
    }
    const results = await SkillResolver.search(arg, 10);
    console.log(`\n[skills.sh] Found ${results.length} skills for "${arg}":\n`);
    for (const r of results) {
      const installs = r.installs != null ? ` (${r.installs.toLocaleString()} installs)` : "";
      console.log(`  • ${r.id}${installs}`);
    }
    console.log(`\nTo add a skill:\n  liate skills add <id>\n`);
    return;
  }

  if (sub === "add") {
    if (!arg) {
      console.error("Usage: liate skills add <owner/repo/skill>");
      process.exit(1);
    }
    const res = await SkillResolver.add(arg);
    console.log(`\n[Liate] Added skill '${res.skill.name}' (${res.skill.instructions.length} bytes)`);
    console.log(`Saved: ${res.savedPath}`);
    if (res.updatedAgentJson) console.log(`Updated: ${res.updatedFile || "agent.json"} (${res.updatedKey || "skills"})\n`);
    return;
  }

  if (sub === "update") {
    const res = await SkillResolver.update();
    console.log(`\n[Liate] Updated ${res.updated.length} skill(s) from upstream.`);
    for (const u of res.updated) {
      console.log(`  • ${u.slug} (${u.source}, ${u.bytes} bytes)`);
    }
    console.log();
    return;
  }

  console.error("Usage: liate skills <find|add|update> [arg]");
  process.exit(1);
}
