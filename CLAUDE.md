# CLAUDE.md — Liate (`escvinod/liate` · `liate.cpp` · `https://liate.dev`)

See [`AGENTS.md`](./AGENTS.md) for contributor engineering rules and [`skills/liate/SKILL.md`](./skills/liate/SKILL.md) for the official Liate agent-authoring skill (`Class = Agent`, `llm · integration · agent · tools · environment` + `L·I·A·T·E` shorthand, C++23 core, TypeScript/Python SDKs, CLI, durable workflows/DAGs/graphs, MCP v2, A2A, and vector knowledge).

Quick checks:
- `node scripts/build-cpp.mjs && ctest --test-dir build --output-on-failure` — build C++23 + Rust engine and run native tests
- `cargo test --workspace --offline` — run Rust core unit tests
- `cd sdk/liate-ts && bun run typecheck && bun test` — run TypeScript SDK checks
- `cd sdk/liate-py && python -m unittest discover -s tests` — run Python SDK tests
