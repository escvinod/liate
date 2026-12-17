// src/scaffold/project.ts
// Liate — Project Scaffolder (TypeScript & Python L·I·A·T·E Agent Templates)
// Zero hardcoded models: always resolves Layer [L] and Layer [E] from caller or live provider discovery.

import fs from "node:fs";
import path from "node:path";
import { normalizeModelConfig } from "@/layers/llm/normalize";
import { getProvider, listProviders } from "@/layers/llm/providers/registry";
import { VERSION } from "@/core/version";

export interface ScaffoldOptions {
  name: string;
  model?: string;
  provider?: string;
  availableModels?: string[];
  targetDir?: string;
  lang?: "ts" | "py";
  skills?: string[];
  shorthand?: boolean;
}

export interface ScaffoldResult {
  projectName: string;
  className: string;
  model: string;
  provider: string;
  lang: "ts" | "py";
  projectDir: string;
  files: string[];
}

function toPascalCase(str: string): string {
  return str
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join("");
}

function buildEnvConfig(providerId: string): { envObj: Record<string, string>; envExample: string } {
  const providerDef = getProvider(providerId);
  const keys = providerDef?.envKeys?.length
    ? providerDef.envKeys
    : providerId === "ollama"
      ? []
      : [`${providerId.replace(/[^a-z0-9]/gi, "_").toUpperCase()}_API_KEY`];

  const envObj: Record<string, string> = {};
  const lines: string[] = [];

  for (const key of keys) {
    envObj[key] = `$${key}`;
    lines.push(`${key}=your_${key.toLowerCase()}_here`);
  }

  if (providerId === "deepgram-in") {
    envObj.DEEPGRAM_REGION = "$DEEPGRAM_REGION";
    lines.push("DEEPGRAM_REGION=in");
  }

  return {
    envObj,
    envExample: lines.length ? lines.join("\n") + "\n" : "# No API key required\n"
  };
}

export function scaffoldProject(options: ScaffoldOptions): ScaffoldResult {
  const rawName = options.name.trim();
  if (!rawName) {
    throw new Error("Agent project name is required.");
  }

  if (!options.model || !options.model.trim()) {
    throw new Error(
      "Missing required Layer [L] model for scaffoldProject. Pass '--model <provider/model>' or configure a provider key for dynamic discovery."
    );
  }

  const normalized = normalizeModelConfig(options.model);
  const provider = (options.provider || normalized.provider).toLowerCase();
  const modelRef = `${provider}/${normalized.model}`;

  const cleanName = rawName
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/^-+|-+$/g, "");

  if (!cleanName) {
    throw new Error(
      `Invalid agent project name '${rawName}'. Use alphanumeric characters and hyphens.`
    );
  }

  const className =
    toPascalCase(cleanName) + (cleanName.toLowerCase().endsWith("agent") ? "" : "Agent");
  const targetDir = options.targetDir
    ? path.resolve(options.targetDir)
    : path.resolve(process.cwd(), cleanName);
  const lang: "ts" | "py" = options.lang === "py" ? "py" : "ts";
  const skills = options.skills?.length ? options.skills : ["vercel-labs/skills/find-skills"];
  const { envObj, envExample } = buildEnvConfig(provider);
  const availableProviders = [...listProviders().map((p) => p.id), "deepgram-in", "deepgram-eu"].join(", ");
  const liveModelsComment = options.availableModels?.length
    ? `Live models discovered from ${provider}: ${options.availableModels.slice(0, 8).join(", ")}`
    : `Discover live models dynamically: await LiateLlmClient.fetchModels("${provider}") or GET /models?provider=${provider}`;

  if (fs.existsSync(targetDir)) {
    const existing = fs.readdirSync(targetDir);
    if (existing.length > 0) {
      throw new Error(`Target directory '${targetDir}' already exists and is not empty.`);
    }
  } else {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  let filesToWrite: Record<string, string>;

  if (lang === "py") {
    const pyprojectContent = `[project]
name = "${cleanName}"
version = "0.1.0"
description = "AI Agent built with Liate"
requires-python = ">=3.9"
dependencies = [
    "liate>=${VERSION}"
]
`;

    const pyEnvEntries = Object.keys(envObj)
      .map((k) => `        "${k}": os.environ.get("${k}", "$${k}"),`)
      .join("\n");

    const pyKeys = options.shorthand
      ? { L: "L", I: "I", A: "A", T: "T", E: "E" }
      : { L: "llm", I: "integration", A: "agent", T: "tools", E: "environment" };

    const agentPyContent = `import os
import sys
from liate import liate

class ${className}(liate):
    """${className} — OOP AI Agent (llm · integration · agent · tools · environment | shorthand: L · I · A · T · E)"""

    # Layer [llm / L] format: "<provider>/<model>" or MultiModelMap {"default": "<provider>/<model>", ...}
    # Registered providers: ${availableProviders}
    # ${liveModelsComment}
    ${pyKeys.L} = "${modelRef}"
    ${pyKeys.I} = { "memory": "sessions/${cleanName}" }
    ${pyKeys.A} = {
        "name": "${cleanName}",
        "intent": "AI Agent built with OpenLiate",
        "max_steps": 5,
        "skills": ${JSON.stringify(skills)},
    }
    ${pyKeys.T} = {}
    ${pyKeys.E} = {
${pyEnvEntries || '        # Configure provider environment variables'}
    }

def main():
    agent = ${className}()
    prompt = sys.argv[1] if len(sys.argv) > 1 else "Namaste, who are you?"
    result = agent.run(prompt)
    print(result.text)

if __name__ == "__main__":
    main()
`;

    filesToWrite = {
      "pyproject.toml": pyprojectContent,
      "agent.py": agentPyContent,
      ".env.example": envExample,
      "README.md": `# ${cleanName}\n\nAI Agent scaffolded with **Liate** (${modelRef}).\n\n\`\`\`bash\npython agent.py "Hello!"\n\`\`\`\n`,
    };
  } else {
    const pkgJson = {
      name: cleanName,
      version: "0.1.0",
      private: true,
      type: "module",
      scripts: {
        start: "bun run agent.ts",
        serve: "liate serve agent.json --port 7071",
      },
      dependencies: {
        "@openliate/liate": `^${VERSION}`,
      },
    };

    const agentJson = options.shorthand
      ? {
          L: modelRef,
          I: { memory: `sessions/${cleanName}` },
          A: {
            name: cleanName,
            intent: "AI Agent built with Liate",
            maxSteps: 5,
            skills,
          },
          T: {},
          E: envObj,
        }
      : {
          llm: modelRef,
          integration: { memory: `sessions/${cleanName}` },
          agent: {
            name: cleanName,
            intent: "AI Agent built with Liate",
            maxSteps: 5,
            skills,
          },
          tools: {},
          environment: envObj,
        };

    const tsEnvLiteral = JSON.stringify(envObj, null, 2)
      .split("\n")
      .map((line, idx) => (idx === 0 ? line : `  ${line}`))
      .join("\n");

    const tsKeys = options.shorthand
      ? { L: "L", I: "I", A: "A", T: "T", E: "E" }
      : { L: "llm", I: "integration", A: "agent", T: "tools", E: "environment" };

    const agentTsContent = `import { liate } from "@openliate/liate";

export class ${className} extends liate {
  // Layer [llm / L] accepts "<provider>/<model>" or a MultiModelMap ({ default: "<provider>/<model>", fast: "..." })
  // Registered providers: ${availableProviders}
  // ${liveModelsComment}
  ${tsKeys.L} = "${modelRef}";
  ${tsKeys.I} = { memory: "sessions/${cleanName}" };
  ${tsKeys.A} = {
    name: "${cleanName}",
    intent: "AI Agent built with Liate",
    maxSteps: 5,
    skills: ${JSON.stringify(skills)},
  };
  ${tsKeys.T} = {};
  ${tsKeys.E} = ${tsEnvLiteral};
}

if (import.meta.main) {
  const agent = new ${className}();
  const prompt = process.argv.slice(2).join(" ") || "Namaste, confirm you are running Liate.";
  const result = await agent.run(prompt);
  console.log(result.text);
  await agent.close();
}
`;

    filesToWrite = {
      "package.json": JSON.stringify(pkgJson, null, 2) + "\n",
      "agent.json": JSON.stringify(agentJson, null, 2) + "\n",
      "agent.ts": agentTsContent,
      ".env.example": envExample,
      "README.md": `# ${cleanName}\n\nAI Agent scaffolded with **Liate**.\n\n## Layer \`${tsKeys.L}\` Model Configuration\n\nSet \`${tsKeys.L}\` (or 1-letter shorthand \`L\`) in \`agent.json\` / \`agent.ts\` using \`"<provider>/<model>"\` or a \`MultiModelMap\`.\n\n- **Registered providers**: \`${availableProviders}\`\n- **Dynamic discovery**: \`await LiateLlmClient.fetchModels("${provider}")\` or \`GET /models?provider=${provider}\`\n\n\`\`\`bash\nliate run agent.json "Hello!"\n\`\`\`\n`,
    };
  }

  const createdFiles: string[] = [];
  for (const [relPath, content] of Object.entries(filesToWrite)) {
    const fullPath = path.join(targetDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, "utf-8");
    createdFiles.push(relPath);
  }

  return {
    projectName: cleanName,
    className,
    model: modelRef,
    provider,
    lang,
    projectDir: targetDir,
    files: createdFiles,
  };
}
