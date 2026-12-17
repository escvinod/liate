# Changelog — Liate

All notable changes to Liate (`liate.cpp`): Runtime for Object-Oriented Agents — Maintained by escvinod · https://liate.dev

---

## v0.6.0 (Dec 18, 2026) — C++23 Engine (`liate.cpp`) + Rust Core · Runtime for Object-Oriented Agents

### v0.6.0 (Dec 18, 2026)
- **Major Shift to C++23 (`liate.cpp`) + Rust Core:** Rebuilt the primary runtime across all 5 L·I·A·T·E layers (`include/liate/`, `src/{llm,integration,agent,tools,environment,runtime,cli,core}`) in native C++23, backed by Rust crates (`rust/aum`, `rust/om`, `rust/mcp`, `rust/ffi`, `rust/bindings-wasm`) over C ABI (`liate.dll` / `liate_cpp`).
- **Positioning & Brand Alignment (`liate.dev`, `escvinod/liate`):** Updated runtime, CLI, SDKs, installers (`install.sh`, `install.ps1`, `Dockerfile`), skills, and docs to **`Runtime for Object-Oriented Agents`** (`A Class is an Agent`).
- **Clean `liate.cpp` Root + Language SDKs (`sdk/`):** Organized root as a C++23 + Rust workspace with TypeScript (`sdk/liate-ts`) and Python (`sdk/liate-py`) SDKs wired to the native C++23 engine (`bun:ffi` and `ctypes` bridges).
- **Cross-Platform Rust HTTP & MCP Transport (`rust/mcp`):** Powered by official Rust MCP SDK (`rmcp`) and `reqwest` + `native-tls` with UDP DNS fallback (`liate_http_execute`), supporting OpenRouter, Sarvam, Cloudflare Workers AI, Neon AI Gateway, and any OpenAI-compatible/Anthropic/Gemini provider.
- **Orchestration, Memory & Checkpoints in C++23:** Native C++23 implementations for `ReactLoop`, `DAG` scheduler, `MultiAgent` teams, `CheckpointStore`, Layer `[E]` sandbox & redaction, and `liate-cpp-bench` (`benchmark/benchmark_cpp.cpp`).
- **Synchronized `v0.6.0` Across All Targets:** Unified `CMakeLists.txt`, `Cargo.toml`, C++ CLI/server/C-API, Rust HTTP User-Agent, TypeScript SDK, Python SDK, `liate.schema.json`, `SKILL.md`, and Mintlify docs under `scripts/bump.mjs`.

---

## v0.5.1 (Dec 6, 2026) — Open Source OOP Runtime Positioning & Brand Alignment

### v0.5.1 (Dec 6, 2026)
- **Open Source OOP Runtime Positioning (`README*`, `package.json`, PyPI & Docs MDX):** Standardized package descriptions, keywords, headers, CLI help output, installers, `SKILL.md`, `llms.txt`, and documentation copy around **Open Source OOP Runtime for AI Agents** (`A Class is an Agent`).
- **Clear Brand Separation (`Liate` Runtime vs. `OpenLiate` Organization):** Updated repository documentation, MDX guides, and code headers so **Liate** consistently names the runtime and SDK product, while **OpenLiate** designates the open-source foundation organization, package scope (`@openliate/liate`), and GitHub repository (`OpenLiate/Liate`).
- **Synchronized Sequential SemVer Release (`v0.5.1`):** Synchronized npm (`openliate`, `@openliate/liate`), PyPI (`liate`, `openliate`), Deno, skill metadata, and documentation versions cleanly to `v0.5.1` without skipping patch increments.

---

## Sprint 10: Canonical Lowercase Authoring (`llm · integration · agent · tools · environment`), MultiAgent Teams, Acyclic `DAG`, System `.liate` FS & Cross-Runtime Parity (v0.5.0, Dec 5, 2026)

### v0.5.0 (Sprint 10 — Dec 5, 2026)
- **Canonical Lowercase Alignment (`llm · integration · agent · tools · environment`)**: Standardized self-explanatory lowercase properties across TypeScript & Python `liate` classes, `liate create` scaffolding (`--short` option for `L·I·A·T·E`), all `hub/agents/*`, CLI resolvers/versioning (`src/cli/resolver.ts`, `src/liate.ts`, `AgentVersionControl`), `SKILL.md`, READMEs, and Mintlify docs — keeping 1-letter `L/I/A/T/E` and TitleCase 100% compatible.
- **Unified `.liate` System Filesystem (`src/core/fs.ts` & `sdk/python/src/liate/fs.py`), Layer `[E]` Path Sandbox & Layer `[T]` `builtin:fs` Tool**: Centralized `.liate/` directory resolution (`LIATE_HOME`, `resolveLiateRoot`, `resolveLiateSubdir`, `resolveSafePath`, symlink escape checks, and atomic file/JSON writes) across logs, checkpoints, durable SQLite runs, sessions, versioning, skills, env loader, and MCP registry; extended Layer `[E]` `SandboxConfig` (`allowedPaths`, `deniedPaths`, `denyFs`, `readOnlyFs`, `.env`/credential protection) and added built-in `fs` tool (`list`, `read`, `stat`, `search`, gated `write`/`mkdir`) with clean WASM edge isolation.
- **First-Class Multi-Agent Collaboration (`MultiAgent` / `Team` in TS + Python & Live Sarvam Hub Team)**: Added `src/layers/agent/orchestration/multi-agent.ts` and `sdk/python/src/liate/orchestration/multi_agent.py` supporting 5 coordination topologies (`supervisor`, `handoff`, `swarm` [round-robin & moderator], `broadcast`, and `pipeline`) over heterogeneous `liate` classes, instances, callables, AUM specs, and remote A2A peer URLs — with isolated local member memory/tools, explicit shared blackboard state, `maxTurns`/`maxHandoffs` loop guards, Layer `[A]` `team` wiring (`agent.runTeam()`, `AUM.parse`), redacted Layer `[E]` `team.*` audit events, and live `hub/agents/multi-agent/` Sarvam 105B showcase verified on compiled CLI (`dist/cli/liate.exe`).
- **First-Class OOP `Step`, `Workflow`, Strict Acyclic `DAG`, Cyclic `Graph` & `Plan` (TS + Python Parity)**:
  - `DAG` (`src/layers/agent/orchestration/dag.ts`): Kahn topological wave scheduler, multi-parent barrier joins (`{{nodes.<id>.text}}`), `when` conditional branch skip, strict cycle detection/rejection, durable resume (`agent.runDAG()`, `agent.resumeDAG()`, `POST /dag/resume`, `liate dag resume`).
  - `Step`, `Workflow`, cyclic `Graph` (`END`, `maxIterations`, shared state, per-visit durable replay), and `Plan` (`requireApproval` HITL, self-repair, `replanOnFailure`), with mirrored Python implementations in `sdk/python/src/liate/orchestration/` (`__init__.py`, `template.py`, `step.py`, `executor.py`, `workflow.py`, `dag.py`, `graph.py`, `plan.py`, `multi_agent.py`).
- **Cross-Runtime Node.js / Bun SQLite & Disk HITL Checkpoints**: Added `src/core/sqlite.ts` (`node:sqlite` + `bun:sqlite`), `shared_state` schema migration, and disk-persisted HITL `CheckpointStore` (`.liate/checkpoints` default outside tests) across both TypeScript and Python SDKs.
- **Layer `[E]` Structured Agent Logs (`logs.ts` & `logs.py`)**: Added append-only JSONL execution/LLM/tool/orchestration/HITL logging (`.liate/logs` default outside tests) with automatic `$VAR` & credential redaction, `agent.getLogs()`, `liate logs` CLI command (`--follow`), and `GET /logs` HTTP endpoint across TypeScript and Python SDKs.
- **Interactive CLI & Operational Pure-Backend HTTP APIs**: Added CLI `liate console`, `liate run -i`, and inline HITL JSON prompts (`src/cli/console.ts`, `src/cli/hitl.ts`), plus JSON APIs `GET /checkpoints`, `GET /hitl/checkpoints`, `POST /evals/run`, `GET /flows/data`, `GET /schema`, and `GET /openapi.json` (pure backend runtime with zero HTML/UI views).
- **Modular Core Refactor**: Split `src/layers/llm/client.ts` into `client/{shared,chat,audio,voice-agent,models}.ts`, `step.ts` into `{template,step,executor}.ts`, `agent.ts` into `harness/{context,agent}.ts`, `hono.ts` into `src/routes/{agents,execution,orchestration,observability}.ts`, and `cli/index.ts` into `src/cli/commands/*`.
- **Fastly WASM Edge Runtime & Native Deno Support**: Upgraded `src/runtime/wasm.ts` (`createEdgeApp`, `dist/runtime/wasm.js`, `--target browser` pure Web-Standard build), added `deno.json` + `Deno.serve` support in `src/runtime/hono.ts`, implemented bounded `429`/`5xx` retries in `resilientFetch` and `registerApiToolPreset` in `tools/api/registry.ts`, and removed dead stubs (`uuid.ts`, `a2a.ts`).
- **SDK Declarations, Version Engine, Schema/OpenAPI & CLI/Bundle Loading**: Added `.d.ts` emission with `@/` rewriting (`scripts/build-types.mjs`), Web-Standard SemVer 2.0.0 & runtime engine (`src/core/version.ts`, `sdk/python/src/liate/version.py`, `A.minLiateVersion`, `node scripts/bump.mjs --check`), Draft 2020-12 AUM JSON Schema + OpenAPI 3.1 generator (`src/core/schema.ts`, `liate.schema.json`, `GET /schema`, `GET /openapi.json`, `liate schema`), externalized dynamic TS loading (`ensureLiatePackageResolution`) for compiled `liate.exe` / Node `dist/bin.js`, Hono `bootScheduledAgent()`, and Python `AgentRunResult.text`.
- **Automated Verification**: Verified **83 passing tests (624 assertions across 9 TypeScript test files)**, **20 passing Python unit tests**, `tsc --noEmit` exit 0, 8/8 build targets, and live `sarvam/sarvam-105b` multi-agent CLI execution.

---

## Sprint 9: Open-Source Vector DBs (`pinecone-local` & `pg_pinecone`), Deepgram India Residency & 2026 Agent Discovery (v0.4.5, Dec 1 – Dec 4, 2026)

### v0.4.5 (Sprint 9 — Dec 4, 2026)
- **Multi-Runtime Installers & Daily Gist Telemetry (`Dec 1, 2026`)**: Upgraded `install.ps1` and `install.sh` for Bun, Node, Python, and Deno runtimes, alongside automated daily stats workflow updates (`.github/workflows/stats.yml`).
- **Keyless `pinecone-local` & Open-Source `pg_pinecone` Vector RAG**: Added `pinecone-local` (`http://127.0.0.1:5081`) and `pg_pinecone` (`CREATE EXTENSION IF NOT EXISTS pg_pinecone`, `USING pinecone`) to `Knowledge`.
- **Deepgram Regional Residency (`deepgram/` & `deepgram-in/`)**: Added `src/layers/llm/providers/deepgram.ts` and `hub/agents/deepgram-agent/agent.json`.
- **2026 AI Agent Discovery (`agentskills.io` & `llmstxt.org`)**: Added `skills/liate/SKILL.md`, `llms.txt`, `AGENTS.md`, `CLAUDE.md`, and local SKILL directory resolution.
- **Verified Test Suite**: Expanded `bun test` to **58 passing tests (316 assertions across 6 test files)** plus `tsc --noEmit` and package/CLI builds.

---

## Sprint 8: OpenLiate Ecosystem & Mintlify Pro Docs — OOP Headline, URL Unification & Docs Maturity (v0.4.0, Nov 29 – Nov 30, 2026)

### v0.4.0 (Sprint 8 — Nov 29, 2026: Ecosystem Docs, Mintlify 2026 & OOP Branding)
- **Mintlify 2026 Native Migration**: Migrated full documentation to native Mintlify 2026 engine (`docs.json`), replacing legacy Fumadocs. Applied monochrome neutral dark theme (`almond`), 238-dot matrix SVG logos, smooth scrolling, and hidden scrollbars for a production-grade docs experience.
- **Mintlify OSS Program**: OpenLiate selected for the **Mintlify OSS Program** — READMEs and MDX docs fully aligned to reflect the selection with updated badges and branding.
- **OOP Headline Standardization**: Standardized *"A Class is an Agent"* and *"Let's Try Liate"* as the canonical headlines across all surfaces — npm, PyPI, README.md, MDX docs, and all hub agents.
- **Ecosystem URL Unification**: All ecosystem URLs unified to `liate.dev` (homepage) and `docs.liate.dev` (documentation) across every README, docs page, and package config.
- **Sprint 7 MDX Documentation**: Fully documented all Sprint 7 runtime features — Durable Workflows, CronScheduler, A2A v1.0, HITL Checkpointing, and all 21 verified Hub Agents — in MDX for the new Mintlify docs portal.
- **npm & PyPI Branding Alignment**: Standardized header copy and OOP positioning across both npm (`openliate`, `@openliate/liate`) and PyPI (`liate`, `openliate`) package descriptions.
- **TypeScript Declaration Emission (`Nov 30, 2026`)**: Added generated `.d.ts` type declarations and Sprint 8 release packaging.
- **Traction Milestone**: Surpassed **~7K+ direct (`14.5K+` incl. PyPI mirrors) downloads** across npm (`4,170`) and PyPI (`2,817` direct / `10,420` incl. mirrors) in first 5 weeks since launch.

---

## Sprint 7: A Class IS an Agent — Durable Workflows, Cron, A2A v1.0, FDE & Physical AI Agents (v0.3.5, Nov 27, 2026)

### v0.3.5 (Sprint 7 — Nov 27, 2026: Durable Runtime, FDE & Physical AI Agents)
- **A2A v1.0 Protocol (`src/layers/agent/a2a/`)**: Compliant `/.well-known/agent-card.json` & `/.well-known/agent.json` discovery, JSON-RPC `POST /a2a` server, and `A2AClient` peer invocation.
- **Durable Execution & HITL Checkpointing (`src/layers/agent/checkpoint/`)**: Added `CheckpointStore` for HITL pause/resume (`POST /resume`) and `DurableRunStore` (`bun:sqlite`) for crash-safe step replay (`agent.resumeWorkflow(runId)`).
- **Workflows & Cron (`src/layers/agent/orchestration/workflow.ts`, `src/runtime/cron.ts`)**: Added `WorkflowRunner` (`sequence`, `parallel`, `branch`, `sleep`, `retries`, `{{steps.<id>.text}}`) and zero-dependency `CronScheduler` (`A.schedule`, `GET /cron`, `POST /workflow/resume`).
- **Typed Structured Outputs, Evals & Telemetry**: Added `StructuredOutputResolver` (Zod/JSON Schema + 1-step self-repair), `EvalRunner` + built-in scorers, and `TelemetryTracer` (`p50`/`p95`/`p99`, TTFT, TTFC).
- **FDE & Physical AI Hub (`21/21` Verified Live Agents)**: Added & aligned `cold-chain-agent` (FDE SQLite IoT + SOP), `phoneyaan-agent` (live Android ADB), `photographer-agent` (webcam), `screen-agent` (desktop PNG), `system-agent` (OS control), `scheduler-agent` (SQLite cron), `supabase-dba-agent` (live Neon Postgres), `welcome-sms-agent` (live Postgres + Sarvam `mayura:v1` + Twilio), `zod-guard-agent`, `langchain-agent`, `railyaan-agent`, `agentyaan-agent`, and `raksha-agent`.
- **Automated Verification**: Expanded `bun test` to **56 passing tests (234 assertions across 6 files)** with `tsc --noEmit` exit 0.

---

## Sprint 6: Full L·I·A·T·E Modularization, Multi-Model L, Sub-Agents, Vector RAG & Open Source Governance (v0.3.0, Nov 26, 2026)

### v0.3.0 (Sprint 6 — Nov 26, 2026: Modular 5-Layer Architecture & Contributor-Ready Ecosystem)
- **Layer `[L]` Modularization & Multi-Model Map**: Split `src/layers/llm/` into `providers/`, `transport/`, `normalize.ts`, `client.ts`, `router.ts`, and `model.ts`. Added `MultiModelMap` (`L: { default, fast, reason }`) + `modelTag` routing, and added the **Groq** provider (`src/layers/llm/providers/groq.ts`).
- **Layer `[I]` Universal Integration, 3 Memory Backends & 2026 Vector RAG**: Organized `src/layers/integration/` into `memory/adapters/` (Local JSON, SQLite/Turso `libsql://`, PostgreSQL/Neon/Supabase via `Bun.SQL`), `knowledge/sources/` (local files + 2026 `pgvector` HNSW cosine `<=>` + Pinecone `2026-07` REST API) with dynamic `embeddings.ts`, `context/` (`ContextManager` for `I.context`), `lib/`, `repo/`, and `connectors/` (`http-api` for `I.apis`, `webhook` for `I.webhooks`).
- **Layer `[A]` Sub-Agents, Versioning & Modular Skills**: Organized `src/layers/agent/` into `harness/`, `loop/`, `skills/sources/`, `orchestration/subagent.ts` (`A.subAgents` with `modelTag` pointers to `L`), and `versioning/` (`AgentVersionControl` SHA-256 snapshots, diffs, and rollbacks with zero `E` secrets stored).
- **Layer `[T]` & `[E]` Modularization**: Split `src/layers/tools/` into `mcp/` (`client`, `stdio`, `http`, `inline` MCP v2, `server`), `builtin/` (`datetime`, `math`), `api/` (`createApiTool`), and `registry/resolver.ts`. Split `src/layers/environment/` into `env/loader.ts`, `sandbox/guard.ts`, and `resolver.ts`.
- **Open-Source Governance**: Added `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `.github/PULL_REQUEST_TEMPLATE.md`, and `.github/ISSUE_TEMPLATE/*`.
- **Automated Verification**: Expanded `bun test` to 38 passing tests (154 assertions) across `tests/core.test.ts`, `tests/layers.test.ts`, and `tests/sprint6.test.ts`.

---

## Sprint 5: Global Gateways, Live Streaming, Sandbox Hardening & Automated Tests (v0.2.1 → v0.2.5, Nov 23 – Nov 25, 2026)

### v0.2.5 (Sprint 5 Conclusion — Nov 25, 2026: Production Streaming, Global Gateways & Zero-Default Runtime)
- **v0.2.4 — Dynamic Ollama & OpenRouter Gateways + Strict Layer `[L]`**: Added zero-hardcode support for local **Ollama** (`ollama/<model>` via `http://localhost:11434/v1`) and **OpenRouter** (`openrouter/<vendor>/<model>` via `https://openrouter.ai/api/v1` with `HTTP-Referer`, `X-Title`, and `X-OpenRouter-Title` headers and 469+ live discoverable models). Fixed double-stripping of `vendor/model` and `model:tag` slugs in `src/layers/llm/model.ts`. Removed silent hardcoded model fallbacks across `om.ts`, `harness.ts`, `model.ts`, `resolver.ts`, and `hono.ts` (`LIATE_MODEL` env support for ephemeral runs). Added `hub/agents/ollama-agent/agent.json` and `hub/agents/openrouter-agent/agent.json`.
- **v0.2.3 — Layer `[E]` Sandbox, Layer `[T]` MCP Retry & Layer `[I]` Remote Session**: Added active `EnvironmentResolver.assertNetworkAllowed()` (`denyNetwork` + `allowedDomains`) and `runWithTimeout()` in `src/layers/environment/sandbox.ts`; wired opt-in `sandboxTimeoutMs` into `ReActLoop`. Added 15s timeout + bounded retry (`fetchWithRetry`) for remote HTTP/SSE MCP servers in `src/layers/tools/mcp.ts`. Added `RemoteSessionAdapter` injection to `Session` and optional `agentId`/`email` fields in `LayerI` / `AUMSchema`.
- **v0.2.2 — End-to-End SSE Streaming & Python SDK Parity**: Added `parseSseStream` (`stream`, `onToken`, `onReasoningToken`) in `LiateLlmClient`, wired live token/step callbacks through `ReActLoop`, CLI (`liate run`, `liate chat`), and Hono `POST /stream`. Aligned Hono `/run`, `/chat`, and `/stream` with Python SDK `{ module, prompt, keys }` payloads and added `agent.stream()` to `sdk/python`.
- **Automated Test Suite & Cleanup**: Added 16-case `bun test` suite (`tests/core.test.ts`, `tests/layers.test.ts`) covering AUM, OM, and all 5 `L · I · A · T · E` layers, and removed unused `jszip` dependency.

---

## Sprint 4: Agent Benchmarks, 7 OOP Paradigms, Architecture Validation & Pure MDX Docs (v0.1.6 → v0.2.0, Nov 19 – Nov 22, 2026)

### v0.2.0 (Nov 22, 2026 — Architecture Validation & Pure MDX Docs)
- **NVIDIA Keynote 2026 Architecture Parity**: Formal 1-to-1 indexed mapping of Liate's 5 mathematical layers ($L \circ I \circ A \circ T \circ E$) with Jensen Huang's 5 Elements of an Agent (Model, Knowledge, Harness, Tools, Sandbox). Enforced strict `#1`, `#2`, `#3` indexing doctrine across all READMEs and SDKs.
- **Dev-Native MDX Docs Package**: Refactored `docs/` into a standalone, lightweight MIT-licensed content package (`@openliate/docs`). Stripped all website code, dependencies, and build overhead from the open-source repo for zero-friction community contributions.
- **Hardware & Runtime Benchmark Verification**: Verified 32.45 µs average agent instantiation overhead, 30,821 agent instantiations/sec throughput, and 2.76 ms for 50-agent parallel swarm initialization on real hardware. Full report in `benchmark/README.md`.
- **Hello Agent Standardization**: Replaced legacy "Hello World" patterns with the "Hello Agent" convention across runtime examples and CLI runners.
- **Traction & Ecosystem Growth**: Surpassed 2,087+ package installs across npm (`openliate`, `@openliate/liate`) and PyPI (`liate`, `openliate`); inducted into Exa.ai (YC S21) Startup Program and Sarvam AI Startup Program 2026.

### v0.1.6 (Nov 19, 2026 — High-Speed Runtime Benchmark, 7 OOP Paradigms Suite & Model Payload Hardening)
- **1,860x to 2,668x Faster Framework Overhead Benchmark (`benchmark_runtime.ts`)**: Proved native Object-Oriented Programming (OOP) agent instantiation latency at 31.86 µs – 45.70 µs vs LangChain's ~85,000 µs (up to 2,668x faster) and achieving over 31,380 agent boots/second on real hardware. Full reproducible benchmark report published in `benchmark/README.md`.
- **7 OOP Core Paradigms Formal Verification Suite (`benchmark_oop.ts`)**: Real execution test verifying Class, Object, Inheritance, Polymorphism, Encapsulation, Abstraction, and Composition running natively on Sarvam 105B Indic foundation model.
- **Production Adoption Milestone (1,495+ Downloads)**: Crossed 1,495 total installs across npm (801: `openliate` + `@openliate/liate`) and official PyPI stats (694: `openliate` + `liate`), with over 800+ verified clean human installs (`without_mirrors`).
- **Sarvam AI Payload Sanitizer & Gateway Compatibility**: Hardened `src/layers/llm/model.ts` to automatically strip extraneous metadata fields (`memory`, `intent`, `maxSteps`, `name`, `text`) before dispatching to Sarvam's `/v2/chat/completions` API.
- **Subclass Intent & Swarm Specialization**: Demonstrated polymorphic inheritance where specialized agents (e.g. `CashfreePaymentAgent`) inherit base configurations and execute domain-specific reasoning without DAG/chain overhead.
- **Cryptographic Supply-Chain Verification**: Introduced formal SSH commit signing for enterprise bank-grade integrity, ensuring all commits from v0.1.6 onwards carry verified cryptographic provenance.

---

## Sprint 3: Modular Skills, Multi-Language SDKs & Platform Ecosystem (v0.1.1 → v0.1.5, Nov 13 – Nov 17, 2026)

### v0.1.5 (Nov 17, 2026 — Fumadocs Migration, PyPI & NPM Multi-Package Release, 1-Click Installers & CI/CD Automation)
- **Dual-Package NPM Distribution**: Published both unscoped (`openliate`) and organization-scoped (`@openliate/liate`) packages to npm with cryptographic provenance (`--provenance`).
- **Dual-Package PyPI Distribution**: Published both `liate` and `openliate` Python distributions to PyPI built via Hatchling (`builder.py`).
- **Automated GitHub Actions CI/CD**: Introduced `.github/workflows/release.yml` with OIDC PyPI publishing and npm token authentication, verified end-to-end on GitHub Actions.
- **1-Click Operating System Installers**: Created zero-dependency installation scripts `install.ps1` (Windows PowerShell) and `install.sh` (Linux / macOS) hosted directly under `docs/public`.
- **Fumadocs Documentation Portal Migration**: Replaced legacy static documentation engine with Next.js Fumadocs interactive documentation portal (`docs.liate.dev`), featuring OpenAPI reference playgrounds and AI Doc Search.
- **Official Documentation Assistant (`DocGyan`)**: Cleaned up legacy `doculisa` references across codebase, hub agents, and API routes in favor of official `DocGyanAgent`.
- **Packaging & Version Synchronizer Automation**: Implemented `scripts/packer.mjs`, `scripts/publisher.mjs`, and `scripts/bump.mjs` for synchronized version bumps across TypeScript, Python, and documentation badges.

### v0.1.4 (Nov 15, 2026 — Neon AI Gateway & Gnani AI Voice Integration)
- **Neon AI Gateway (65+ Models)**: Dynamic endpoint resolution for 65+ hosted models and JEV System-One heuristic decision routing.
- **Gnani AI Timbre 3.0 (TTS)**: Dynamic text-to-speech synthesis supporting multi-voice selection (`Shivani`, `Avinash`, etc.).
- **Gnani AI Prisma 3.0 (STT)**: Low-latency Speech-to-Text integration with automated `indic-auto` language detection.
- **Dynamic Audio Pipeline**: Native decoding of raw PCM audio streams, automatic 44-byte RIFF/WAV header synthesis, and CLI auto-saving.
- **Zero-Hardcode Runtime Passthrough**: Schema `.passthrough()` on Layer `[L]` and OM harness ensuring custom options are preserved.
- **Hub Reference Agents**: Reference implementations added in `hub/agents/neon-agent/` and `hub/agents/gnani-agent/`.

### v0.1.3 (Nov 14, 2026 — Mintlify Documentation Suite & Clean Architecture Specification)
- **Mintlify Documentation Engine**: Configured complete `docs/` suite (`docs.json`) for `docs.liate.dev`.
- **Accurate API References**: Aligned `POST /run`, `GET /health`, and `/skills` with real Hono edge runtime contracts on port `7071`.
- **Eliminated Outdated Terminology**: Stripped legacy cluster references, port discrepancies, and multi-cloud marketing claims in favor of real, verified architecture.
- **Unified Branding**: Ensured 100% synchronization across `docs/`, `README.md`, `package.json`, and Python SDK specs.

### v0.1.2 (Nov 14, 2026 — Official Python SDK & 5-Layer AUM Class Parity)
- **Official Python SDK**: Released pip-ready package `liate` under `sdk/python/` with client and Orchestration Module (OM).
- **OOP Class Parity**: 100% symmetry across TypeScript (`agent.ts`), Python (`agent.py`), and JSON (`agent.json`).
- **Identity & Positioning Alignment**: Standardized brand as **"Open Source Backend Layer for AI Agents · From India, For India, Beyond India"**.
- **CLI & SDK Multi-Language Discovery**: Extended dynamic runtime resolvers to discover and execute `.py`, `.ts`, and `.json` agents on the fly.

### v0.1.1 (Nov 13, 2026 — Dynamic Agent Skills, Project Scaffolding & WASM Layer)
- **Dynamic Agent Skills Engine**: Integrated with skills.sh ecosystem (`src/layers/agent/skills.ts`) with `find`, `add`, and `update` commands.
- **Agent Skills HTTP Router**: Mounted `/skills` endpoint in Hono edge runtime.
- **Project Scaffolding**: Built-in `liate create <name> [--py]` / `init` / `new` generator for TypeScript and Python agent templates (`src/scaffold/project.ts`).
- **WASM Runtime Layer**: Added experimental WASM execution module (`src/runtime/wasm.ts`).
- **Layer A Harness Extension**: Dynamic skill prompt formatting and system prompt injection.
- **Monotonic UUID & Integration**: Added RFC 9562 UUIDv7 generator (`src/core/uuid.ts`) and repository integration helpers.
- **Core Versioning**: Added centralized version synchronization utility (`src/core/version.ts`).

---

## Sprint 2: Core Engine, Runtime & CLI (v0.0.6 → v0.1.0, Nov 10 – Nov 11, 2026)

### v0.1.0 (Nov 11, 2026 — Open Source AI Agent Framework)
*Built for OpenLiate AI Agents From India to the World*
- **Universal Container Deployment**: Node 26 Active LTS runner + Bun builder + Astral uv/uvx for native MCP tool execution.
- **Modern Compose Specification**: Zero-cloud local Docker Compose deployment on port `7071` with Sarvam AI.
- **1-Click GitHub Codespaces**: Pre-configured `.devcontainer` with Node 26, Python 3, Bun, and auto-forwarded edge runtime port.
- **Specification Alignment**: Synchronized `agent.json` declarative schema and cleaned documentation.

### v0.0.9 (Nov 11, 2026 — Local Agent Hub)
- Local agent hub under `hub/agents/` with zero remote dependencies.
- Run hub agents directly by name (e.g. `liate run sarvam-agent`).
- `liate hub` command listing local agents, models, and intents.
- Bundled agents: `sarvam-agent` (Sarvam 105B) and `prism-agent` (Sarvam Prism).

### v0.0.8 (Nov 11, 2026 — Unified Developer CLI & Dynamic Resolver)
- Unified developer CLI (`liate`) with native Node script (`dist/bin.js`) and standalone binary (`dist/cli/liate.exe`).
- Dynamic agent resolver supporting `agent.ts`, `agent.json`, and ephemeral CLI agents.
- 3 core execution commands: `liate run [file] <prompt>`, `liate chat [file]`, and `liate serve [file] [--port 7071]`.
- Native dual runtime support for Bun and Node with zero external prompt libraries.

### v0.0.7 (Nov 11, 2026 — Edge Runtime Server)
- High-performance edge HTTP server powered by Hono on port 7071.
- 4 pure endpoints: `GET /health`, `POST /run`, `POST /chat`, `POST /stream`.
- Multi-turn conversational session memory handling via Session provider.
- Real-time Server-Sent Events (SSE) streaming of agent steps and tokens.
- Verified live with Sarvam AI 105B API.

### v0.0.6 (Nov 10, 2026 — OOP Class & Core Architecture)
- Added 5 layers specification in `src/core/spec.ts` (`L · I · A · T · E`).
- Added Agent Unified Module (AUM) in `src/core/aum.ts` supporting shorthand (`L, I, A, T, E`), full name, and lowercase declarations.
- Added Orchestration Module (OM) in `src/core/om.ts` introducing `class liate` base class (`class MyAgent extends liate`).
- Added framework entrypoint in `src/liate.ts` for both SDK imports and direct execution.
- Added standalone native binary compilation via Bun (`bun run compile` / `bun build ./src/liate.ts --compile --outfile dist/liate`).
- Added graceful MCP lifecycle teardown (`agent.close()`) releasing stdio child process pipes on completion.
- Added `src/layers/llm/types.ts` achieving 100% folder symmetry across all 5 layers.
- Adopted modern `@/*` path aliases across the entire codebase with zero relative traversals (`./` or `../`).
- Added `bun-types` and dual runtime type definitions for Bun and Node.
- Verified live execution of `agent.json` with Sarvam AI 105B and `uvx mcp-server-time` in 809ms.

---

## Sprint 1: The 5 Elements Foundation (v0.0.0 → v0.0.5, Nov 1 – Nov 10, 2026)

### v0.0.5 (Layer E: Environment & Sandbox)
- Native `.env` and `.env.local` file parser without external dependencies.
- Secret masking (`sk_r***tLyG`) for logging and debugging.
- Environment variable expansion (`$VAR`).
- Sandbox configuration and domain boundaries.
- Verified end-to-end execution of `agent.json` with Sarvam AI 105B.

### v0.0.4 (Layer T: Tools of MCP Server V2)
- Model Context Protocol (MCP v2) client implementation.
- Stdio transport for local tools (`uvx`, `npx`).
- HTTP/SSE transport for remote MCP servers.
- Verified live with `uvx mcp-server-time`, `npx @modelcontextprotocol/server-memory`, and AgentMail HTTP MCP.
- `createAgentMcpServer`: Expose an Agent as an MCP server.

### v0.0.3 (Layer A: Agent Harness & ReAct Loop)
- ReAct reasoning loop (Reason → Act → Observe → Answer).
- Agent harness with `name` and `intent` (Intent as system prompt).
- Multi-step tool execution cycle.
- Verified live with Sarvam AI 105B.

### v0.0.2 (Layer I: Integration Layer)
- Session memory provider (in-memory and JSON file persistence).
- Knowledge document resolver and search tool generation.
- Multi-turn conversation history tracking.

### v0.0.1 (Layer L: Large Language Models)
- Sarvam AI chat completion client (`sarvam-105b`, `sarvam-105b-conversations`).
- Dual authentication headers (`Authorization: Bearer` and `api-subscription-key`).
- Sarvam System-One decision API integration.
- LLMRouter with dynamic model parameter resolution.

### v0.0.0 (Genesis)
- Initial repository setup and MIT License.
- Open Source AI Agents Framework — Built From India to the World.
