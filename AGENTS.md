# Liate (`escvinod/liate` · `liate.cpp` · `https://liate.dev`) — Agent & Contributor Instructions

**Positioning:** **Runtime for Object-Oriented Agents.** · **Build Once, Run Anywhere — C++23 + Rust (`liate.cpp`).** · **A Class is an Agent · Bring Your Own Framework · Deploy Anywhere.** · 5-Layer Architecture (`AUM`): **`llm` · `integration` · `agent` · `tools` · `environment`** *(1-letter shorthand `L` · `I` · `A` · `T` · `E` equally supported)*.

- For authoring AI agents with Liate (C++/TypeScript/Python/JSON), follow [`skills/liate/SKILL.md`](./skills/liate/SKILL.md).
- **Strict Layer `[L]` Rule:** Never add silent or hardcoded fallback LLM models anywhere in `src/`, `rust/`, `sdk/liate-ts/`, or `sdk/liate-py/`. Models must always be declared explicitly or discovered dynamically from configured provider keys.
- **Layer Architecture:** C++23 core layers live under `src/{llm,integration,agent,tools,environment,runtime,cli,core}` + `include/liate/`; Rust protocol/safety crates live under `rust/{aum,om,mcp,ffi,bindings-wasm}`.
- **Verification before commit/push:** Run `node scripts/build-cpp.mjs`, `ctest --test-dir build --output-on-failure`, `cargo test --workspace --offline`, `cd sdk/liate-ts && bun run typecheck && bun test`, and `cd sdk/liate-py && python -m unittest discover -s tests`.
