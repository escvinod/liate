# Contributing to Liate (`escvinod/liate` · `liate.cpp` · `https://liate.dev`)

Welcome to **Liate (`liate.cpp`)** — **Runtime for Object-Oriented Agents.** **Build Once, Run Anywhere — C++23 + Rust** powered by `AUM` and `OM` (**A Class is an Agent · Bring Your Own Framework · Deploy Anywhere** · `Agent = L ∘ I ∘ A ∘ T ∘ E`), maintained by **escvinod**.

We love clean, focused pull requests. Because Liate is organized cleanly around the 5 mathematical layers (`L · I · A · T · E`), you can contribute new LLM providers, tools, or hub templates without touching core engine files.

---

## 1. Core Design Rules (Non-Negotiable)

1. **Zero Hardcoded Models or Silent Fallbacks**: Never hardcode a default model name or silent fallback across `src/*`, `rust/*`, or `sdk/*`. Always require explicit Layer `[L]` config and resolve credentials from environment variables or runtime options.
2. **Zero Hardcoded Keys**: Never commit API keys, tokens, or `.env` values. Keys must only be read dynamically from environment variables or explicit runtime options.
3. **Clean Modular Filenames**: Keep explicit, descriptive filenames (`providers.cpp`, `react_loop.cpp`, `harness.ts`, etc.).
4. **Keep `L · I · A · T · E` Layers Aligned (`src/` & `include/liate/`)**:
   - `L` (`src/llm/`) — Large Models, gateways, cross-platform Rust HTTP/SSE transport, normalization
   - `I` (`src/integration/`) — Session memory (`sqlite`/`file`), knowledge search, connectors
   - `A` (`src/agent/`) — Identity, ReAct loop, DAG/Graph/Plan/MultiAgent orchestration, HITL checkpoints
   - `T` (`src/tools/`) — Official Rust `rmcp` MCP v2 (Stdio & Streamable HTTP) + builtins (`fs`, `math`, `datetime`)
   - `E` (`src/environment/`) — `.env` loader, secret redaction, `SandboxGuard`, `gen_ai.*` telemetry
   - `runtime/` + `cli/` + `core/` — HTTP/A2A server, Cron scheduler, native `liate` CLI, `c_api.h`

---

## 2. Local Development Setup

**Prerequisites**: C++23 compiler (`g++` / `clang++` / MSVC), CMake + Ninja, Rust toolchain, plus optionally [Bun](https://bun.sh) (`>= 1.2`) and Python (`>= 3.10`) for the `sdk/` bindings.

```bash
# Build native C++23 + Rust core & run CTest:
node scripts/build-cpp.mjs
ctest --test-dir build --output-on-failure
cargo test --workspace --offline

# TypeScript SDK (sdk/liate-ts):
cd sdk/liate-ts && bun install && bun run typecheck && bun test

# Python SDK (sdk/liate-py):
cd sdk/liate-py && python -m unittest discover -s tests
```

---

## 3. Adding a Layer `[L]` Model Provider (2-Step PR)

Adding an OpenAI-compatible provider (e.g. Groq, Cerebras, Together, Fireworks, Mistral) takes **1 new file + 1 line**:

### Step 1: Create `src/layers/llm/providers/<provider>.ts`

```ts
import type { ProviderDefinition } from "@/layers/llm/types";

export const groqProvider: ProviderDefinition = {
  id: "groq",
  name: "Groq",
  version: "v1",
  baseUrl: () => process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1",
  envKeys: ["GROQ_API_KEY"],
  features: {
    tool_calling: true,
    streaming: true,
    reasoning: true
  }
};
```

> All resilient HTTP (`transport/fetch.ts`), SSE streaming (`transport/sse.ts`), key lookup, and `LLMRouter.listModels("<provider>")` discovery work automatically.

### Step 2: Register in `src/layers/llm/providers/registry.ts`

Import your provider and add it to `BUILTIN_PROVIDERS`:

```ts
export const BUILTIN_PROVIDERS: ProviderDefinition[] = [
  sarvamProvider,
  neonProvider,
  gnaniProvider,
  ollamaProvider,
  openrouterProvider,
  groqProvider
];
```

### Step 3: Add a Unit Test

Add normalization / gateway assertion coverage in `tests/` and verify `bun run typecheck && bun test` passes.

---

## 4. Adding a Hub Agent Template

Add a directory under `hub/agents/<agent-name>/agent.json` using standard `L · I · A · T · E` keys and `$ENV_VAR` references (never raw keys):

```json
{
  "L": "provider/model-name",
  "A": {
    "name": "MyAgent",
    "intent": "Clear description of what this agent does.",
    "maxSteps": 8
  },
  "E": {
    "MY_PROVIDER_API_KEY": "$MY_PROVIDER_API_KEY"
  }
}
```

Test locally with:

```bash
bun run src/cli/index.ts hub
```

---

## 5. Commit & Pull Request Guidelines

We follow **Conventional Commits**:

- `feat(llm): add groq provider`
- `feat(tools): support custom mcp headers`
- `fix(runtime): handle empty sse chunk`
- `test(core): add coverage for multi-model map`
- `docs: update provider setup guide`

Before submitting your PR:
- Link any related Issue (`Closes #123`).
- Keep PRs focused on one feature or fix.
- Confirm `bun run typecheck` and `bun test` pass cleanly.
