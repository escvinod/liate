export async function runCreateCommand(args: string[]): Promise<void> {
  const rest = args.slice(1);
  const isPy = rest.includes("--py") || rest.includes("--python");
  const isShort = rest.includes("--short") || rest.includes("-s") || rest.includes("--shorthand");

  const readFlag = (names: string[]): string | undefined => {
    for (let i = 0; i < rest.length; i++) {
      if (names.includes(rest[i]) && rest[i + 1]) return rest[i + 1];
      const eq = rest.find((a) => names.some((n) => a.startsWith(`${n}=`)));
      if (eq) return eq.split("=").slice(1).join("=");
    }
    return undefined;
  };

  const explicitModel = readFlag(["--model", "-m"]) || process.env.LIATE_MODEL;
  const explicitProvider = readFlag(["--provider", "-p"]);

  const skipValues = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    if (["--model", "-m", "--provider", "-p"].includes(rest[i]) && rest[i + 1]) {
      skipValues.add(rest[i + 1]);
    }
  }
  const name = rest.find((a) => !a.startsWith("-") && !skipValues.has(a));
  if (!name) {
    console.error("Error: Missing agent name. Usage: liate create <name> [--model <provider/model>] [--provider <provider>] [--py]");
    process.exit(1);
  }

  let resolvedModel = explicitModel;
  let discoveredModelIds: string[] = [];
  if (!resolvedModel) {
    const { LiateLlmClient } = await import("@/layers/llm/client");
    const { listProviders } = await import("@/layers/llm/providers/registry");
    const candidates = explicitProvider
      ? [explicitProvider]
      : listProviders()
          .filter((p) => p.envKeys.length === 0 || p.envKeys.some((k) => Boolean(process.env[k])))
          .map((p) => p.id);

    for (const prov of candidates) {
      try {
        const models = await LiateLlmClient.fetchModels(prov);
        if (models.length > 0) {
          resolvedModel = models[0].id;
          discoveredModelIds = models.map((m) => m.id);
          console.log(`[Liate] Selected live model from ${prov}: ${resolvedModel}`);
          break;
        }
      } catch (err: any) {
        console.warn(`[Liate] Model discovery skipped '${prov}': ${err?.message || err}`);
      }
    }
  }

  if (!resolvedModel) {
    const { listProviders } = await import("@/layers/llm/providers/registry");
    const providersList = listProviders().map((p) => p.id).join(", ");
    console.error(
      `Error: No model specified and no live models could be discovered from configured API keys.\n` +
      `Pass '--model <provider/model>' or configure a provider key in .env.\n` +
      `Built-in providers: ${providersList}`
    );
    process.exit(1);
  }

  const { scaffoldProject } = await import("@/scaffold/project");
  const result = scaffoldProject({
    name,
    model: resolvedModel,
    provider: explicitProvider,
    availableModels: discoveredModelIds,
    lang: isPy ? "py" : "ts",
    shorthand: isShort
  });
  console.log(`\n[Liate] Scaffolded ${result.lang.toUpperCase()} agent '${result.projectName}' (${result.className})`);
  console.log(`Model:    ${result.model}`);
  console.log(`Location: ${result.projectDir}`);
  console.log(`Files:    ${result.files.join(", ")}\n`);
}
