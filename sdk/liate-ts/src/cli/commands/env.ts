import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { EnvironmentResolver } from "@/layers/environment/resolver";

export function runEnvCommand(args: string[]): void {
  const sub = (args[1] || "list").toLowerCase();
  const envPath = resolve(process.cwd(), ".env.local");

  if (sub === "set" || sub === "add") {
    const pair = args.slice(2).find((a) => a.includes("="));
    if (!pair) {
      console.error("Usage: liate env set KEY=VALUE");
      process.exit(1);
    }
    const eq = pair.indexOf("=");
    const key = pair.slice(0, eq).trim();
    const val = pair.slice(eq + 1).replace(/^["']|["']$/g, "");
    let content = existsSync(envPath) ? readFileSync(envPath, "utf-8") : "";
    const re = new RegExp(`^${key}=.*$`, "m");
    content = re.test(content)
      ? content.replace(re, `${key}="${val}"`)
      : `${content.trim()}\n${key}="${val}"\n`;
    writeFileSync(envPath, content.trim() + "\n", "utf-8");
    console.log(`[Liate] Saved '${key}' (${EnvironmentResolver.maskSecret(val)}) in .env.local`);
    return;
  }

  if (sub === "rm" || sub === "remove" || sub === "delete") {
    const key = args[2]?.trim();
    if (!key) {
      console.error("Usage: liate env rm <KEY>");
      process.exit(1);
    }
    if (existsSync(envPath)) {
      const lines = readFileSync(envPath, "utf-8")
        .split(/\r?\n/)
        .filter((l) => !l.startsWith(`${key}=`));
      writeFileSync(envPath, lines.join("\n").trim() + "\n", "utf-8");
    }
    console.log(`[Liate] Removed '${key}' from .env.local`);
    return;
  }

  if (!existsSync(envPath)) {
    console.log("\n[Liate] No .env.local found. Add a key with: liate env set KEY=VALUE\n");
    return;
  }
  const lines = readFileSync(envPath, "utf-8")
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.trim().startsWith("#") && l.includes("="));
  console.log(`\n[Liate] .env.local (${lines.length} keys):`);
  for (const line of lines) {
    const eq = line.indexOf("=");
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    console.log(`  • ${k}: ${EnvironmentResolver.maskSecret(v)}`);
  }
  console.log();
}
