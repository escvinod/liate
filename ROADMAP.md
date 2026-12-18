# Liate Roadmap — API Infrastructure for AI Agents

> **North Star:** `API Infrastructure for AI Agents.`  
> **Core Hook:** `Turn any AI agent into an API.`  
> **Architecture:** `L[llm] · I[integration] · A[agent] · T[tools] · E[environment]` executed by one open-source **C++23 + Rust** core runtime and configured declaratively through **`liate.json`**.

---

## Core Thesis: Import Once in the Runtime, Declare Forever in `liate.json`

Developers should not repeat `pip install` / `npm install`, framework imports, runner loops, FastAPI/Hono servers, and Dockerfiles for every single agent they build.

- **Install once:** One standalone native binary (`liate.exe` / `liate`, `15.51 MiB`) + one Edge WASM worker (`liate_cf_worker.wasm`, `1.86 MiB`).
- **Write once:** Each agent is just a `liate.json` file selecting any model (`L`), memory/knowledge (`I`), paradigm/SDK pattern (`A`), tools/MCP (`T`), and sandbox/secrets (`E`).
- **Deploy anywhere (BYOC):** Serve locally (`liate serve`), deploy a folder of 10+ `liate.json` agents at once, or publish to **`liate.dev/@<handle>/<agent>`** backed by the developer's own Cloudflare, Neon, Vercel, or VPS cloud.

---

## Baseline Shipped (`v0.6.0` · `main @ d0ab6c1`)

- [x] **C++23 + Rust Core Runtime (`liate-aum`, `liate-om`, `liate-ffi`):** Unified `L·I·A·T·E` parser/normalizer, secret redaction, SQLite3 durable checkpoints, SSRF/path `SandboxGuard`, and official `rmcp 3.16.0` MCP client.
- [x] **Standalone Zero-DLL Binary:** `liate.exe` (`15.51 MiB`) & `liate.dll` (`15.49 MiB`) statically linked with zero external sidecar DLLs.
- [x] **Multi-Step `ReActLoop` & `CodeActLoop`:**
  - Persistent Win32/POSIX Python REPL + RPC tool bridge (`self.<tool>()`, `doc()`, `return_result()`).
  - Zero-Python in-process C++23 Embedded CodeAct VM (`src/agent/vm.cpp`) with operation step budgets (`ExecutionLimitExceeded`) and `auto` fallback.
  - `CodeActValidator` policy guard + deterministic `CodeActLoopGuard` repetition detection.
- [x] **Native C++23 HTTP & A2A v1.0 Server (`src/runtime/server.cpp`):** `GET /health`, `GET /.well-known/agent-card.json` (`/.well-known/agent.json`), `POST /run`, `POST /a2a`, and `GET /checkpoints`.
- [x] **Cloudflare Workers Edge WASM Runtime (`1.86 MiB`, `rust/cloudflare-worker`):** Pure-Rust `EdgeVmSession` + `run_edge_agent_loop` supporting full multi-step **ReAct** and **CodeAct** on Edge isolates (`POST /run`, `POST /a2a`, `POST /a2a/card`).
- [x] **Multi-Provider Routing:** Built-in resolution for `sarvam`, `openrouter`, `groq`, `openai`, `neon`, `vercel`, `cloudflare`, `gemini`/`google`, `ollama`, and `llamacpp`.

---

## Phase 1 (`v0.8.0`): Universal `liate.json` -> Production API Engine

**Goal:** Drop `liate.json` (zero Python/TS imports required) and turn *any* agent paradigm into a hardened REST + SSE + A2A endpoint in one command.

### 1.1 Universal `agent.sdk` & `agent.framework` Schema (`rust/aum` + `liate.schema.json`)
- [ ] Formalize `agent.sdk` alongside `agent.framework` inside Layer `[A / agent]`.
- [ ] Validate parity presets uniformly across Rust AUM and C++23:
  - **SDK Patterns:** `openai-agents` (handoffs + guardrails), `claude-agent-sdk` (workspace/fs + CodeAct + approvals), `google-adk` (root agent + DAG/sub-agents), `pydantic-ai`, `ai-sdk` / `vercel-ai`.
  - **Framework Patterns:** `langgraph` (cyclic `graph` + durable checkpointer + HITL), `crewai` (multi-role `team` + sequential/parallel synthesis), `autogen`, `mastra`, `langchain`.
  - **Native / External Modes:** `react`, `codeact`, `command`, `http`.

### 1.2 Native C++23 & Edge Auto-Dispatch (`src/core/agent.cpp` + `rust/om/src/edge_runtime.rs`)
- [ ] Upgrade `Agent::run` to auto-dispatch declarative `liate.json` definitions directly into C++23 `Graph::run`, `DAG::run`, `Workflow::run`, `MultiAgent::run` (from JSON `team` / `subAgents`), `CodeActLoop::run`, or `ReActLoop::run` — zero external runtime required.
- [ ] Add native C++ `FrameworkBridge` (`src/agent/framework.cpp`) over pipes/HTTP only for users who explicitly attach an external `command` script or `http` endpoint inside `liate.json`.
- [ ] Mirror declarative `graph` / `dag` / `workflow` / `team` dispatch inside `rust/om/src/edge_runtime.rs` so Cloudflare Workers stays 1:1 with local C++23 execution.

### 1.3 Production API Parity (`src/runtime/server.cpp` + `rust/cloudflare-worker`)
- [ ] **`POST /stream`:** Native Server-Sent Events (SSE) token + step streaming endpoint.
- [ ] **`POST /resume`:** HTTP continuation endpoint for paused HITL checkpoints (`/checkpoints`).
- [ ] **API Auth & Rate Guards:** Enforce `Authorization: Bearer $LIATE_API_KEY` verification when configured in `E`.
- [ ] **Multi-Agent Directory Hosting (`liate serve ./agents/`):** Serve 10+ independent `liate.json` files from one binary (`/<name>/run`, `/<name>/stream`, `/<name>/a2a`, `/<name>/.well-known/agent-card.json`).

### 1.4 Zero-SDK Developer Onboarding (`liate.cpp`, Installers, `Dockerfile`, Docs)
- [ ] **`liate init`:** Interactive/flag scaffolder generating starter `liate.json` specs (`--sdk`, `--framework`, `--strategy`).
- [ ] **Direct `SKILL.md` Serving:** `liate serve ./SKILL.md` instantly wraps a Markdown skill into a callable `/run` + `/a2a` endpoint.
- [ ] **Native 1-Line Installers (`install.ps1` & `install.sh`):** Download prebuilt standalone `liate` release binaries directly from GitHub Releases (removing Bun/npm requirement).
- [ ] **Minimal Static Linux `Dockerfile`:** Replace `bun` + `node:26-alpine` with a tiny static Linux C++23 + Rust image built around `liate serve` for Cloudflare Containers and Firecracker MicroVMs.
- [ ] **Documentation Alignment:** Update `README.md` (and Mintlify docs) around **`API Infrastructure for AI Agents.` / `Turn any AI agent into an API.`** and `rmcp 3.16.0`.

---

## Phase 2 (`v0.9.0`): `liate.dev/@` Control Plane & Bring Your Own Cloud (BYOC)

**Goal:** Give every developer an instant public or private API URL (`https://liate.dev/@<handle>/<agent>`) with built-in monetization while execution stays inside **their own cloud**.

- [ ] **CLI Deploy Flow:** `liate login` and `liate deploy` pushing only declarative `liate.json` + optional `SKILL.md` (~2 KB payload, <1s rollout).
- [ ] **`liate.dev/@` Router & Namespace:**
  - `POST https://liate.dev/@<handle>/<agent>/run`
  - `POST https://liate.dev/@<handle>/<agent>/stream`
  - `POST https://liate.dev/@<handle>/<agent>/resume`
  - `POST https://liate.dev/@<handle>/<agent>/a2a`
  - `GET  https://liate.dev/@<handle>/<agent>/.well-known/agent-card.json`
- [ ] **Bring Your Own Cloud (BYOC) Targets:**
  - **Cloudflare Connect:** One-click deploy of `liate_cf_worker.wasm` (`1.86 MiB`) into the developer's own Cloudflare Workers account.
  - **Neon Connect:** Persist conversation memory, checkpoints, and telemetry in user-owned Neon Postgres + route models via Neon AI Gateway.
  - **Vercel / Self-Hosted VPS Connect:** Route `liate.dev/@` signed traffic straight to the user's own Vercel edge endpoint or self-hosted `liate serve` container.
- [ ] **Creator Monetization & API Keys:**
  - Issue consumer Bearer keys (`liate_sk_...`) with per-key rate limits and quota caps.
  - Usage metering (runs, tokens, duration) + Stripe creator payouts so developers can sell access to paid `@handle/agent` APIs.

---

## Phase 3 (`v1.0.0`): Scale, Durability & Ecosystem Discovery

- [ ] **Static Linux `musl` Release & MicroVM Benchmarks:** Cross-compiled zero-dependency Linux static binaries verified inside Firecracker MicroVMs & Cloudflare Containers.
- [ ] **Edge Durable State:** Persistent `/resume` checkpoints backed by Cloudflare Durable Objects / Neon Postgres.
- [ ] **Public `@handle` Agent Directory:** Searchable registry of verified, callable A2A agent APIs (`liate pull @handle/agent`).

---

## Non-Goals (Scope Guardrails)

1. **No Day-1 Multi-Language SDK Sprawl:** `sdk/liate-ts` and `sdk/liate-py` are secondary; all new runtime capabilities target C++23 + Rust core and declarative `liate.json`.
2. **No Visual Drag-and-Drop Builder:** Stay strictly declarative (`liate.json`) + CLI + HTTP/A2A APIs.
3. **No Brand / Positioning Drift:** Do not switch away from **`API Infrastructure for AI Agents.` / `Turn any AI agent into an API.`** before completing Phases 1–2 and measuring developer adoption.
