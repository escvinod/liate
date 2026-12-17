import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, resolve as resolvePath } from "node:path";

export interface SkillSourceResult {
  name: string;
  slug: string;
  instructions: string;
  source: "skills.sh" | "github" | "local" | "inline";
}

function parseSkillName(markdown: string, filePath: string): string {
  const fmMatch = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const nameMatch = fmMatch[1].match(/^name:\s*["']?([a-z0-9][a-z0-9-]*)["']?\s*$/m);
    if (nameMatch?.[1]) return nameMatch[1];
  }
  const fileName = basename(filePath);
  if (fileName.toLowerCase() === "skill.md") {
    return basename(dirname(filePath)) || "local-skill";
  }
  return fileName.replace(/\.md$/i, "") || "local-skill";
}

export async function resolveLocalSkill(cleanSlug: string): Promise<SkillSourceResult | null> {
  if (
    !cleanSlug.startsWith("./") &&
    !cleanSlug.startsWith("../") &&
    !cleanSlug.startsWith("/") &&
    !cleanSlug.endsWith(".md")
  ) {
    return null;
  }

  let fullPath = resolvePath(process.cwd(), cleanSlug);
  if (!existsSync(fullPath)) {
    return null;
  }

  if (statSync(fullPath).isDirectory()) {
    const nestedSkill = resolvePath(fullPath, "SKILL.md");
    if (!existsSync(nestedSkill)) return null;
    fullPath = nestedSkill;
  }

  const text = readFileSync(fullPath, "utf-8");
  return {
    name: parseSkillName(text, fullPath),
    slug: cleanSlug,
    instructions: text,
    source: "local"
  };
}
