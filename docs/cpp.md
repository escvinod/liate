# Liate C++ Migration Blueprint (`cpp.md`)

> **Repo:** `github.com/escvinod/liate` (`liate.cpp` · `@openliate/liate` · `openliate`)  
> **Tagline:** **Runtime for Object-Oriented Agents.**  
> **Architecture:** **C++23 OOP Runtime Engine** + **Rust Core (`rust/aum`, `rust/om`, `rust/mcp`, `rust/ffi`)** + **Thin TS & Python Class SDKs (`1 Class = 1 AI Agent`)**

---

## 1. Pre-Flight Checklist (Before Writing C++)

### A. Install Windows C++ Toolchain
Machine audit on `2026-12-16` confirmed `rustc 1.100.1` (`stable-x86_64-pc-windows-gnu` active, `stable-x86_64-pc-windows-msvc` installed), `cargo 1.100.1`, `bun 1.4.4`, `git 2.56.0`, and `python` are present — **no C++ compiler or build system (`g++`, `clang++`, `cl`, `cmake`, `ninja`, `msbuild`, `emcc`) is installed yet.**

Choose **one** clean Windows toolchain setup (standalone LLVM alone is insufficient because Windows SDK headers/CRT come from MinGW/UCRT or MSVC):

- **Option A — MSYS2 UCRT64 + Clang/GCC (Matches active `rustc` GNU ABI):**
  1. Install **MSYS2** (`C:\msys64`).
  2. In MSYS2 UCRT64 shell, install:
     - `mingw-w64-ucrt-x86_64-clang` (and/or `mingw-w64-ucrt-x86_64-gcc`)
     - `mingw-w64-ucrt-x86_64-cmake`
     - `mingw-w64-ucrt-x86_64-ninja`
  3. Add `C:\msys64\ucrt64\bin` to `PATH`.
- **Option B — Visual Studio Build Tools + CMake + Ninja (MSVC ABI):**
  1. Install **Visual Studio Build Tools** with **"Desktop development with C++"** (`cl.exe`, Windows SDK, CRT) + **CMake** + **Ninja** + optional **LLVM**.
  2. Set `rustup default stable-x86_64-pc-windows-msvc` so Rust `.lib` and C++ `.obj` match ABI cleanly.

Verify all tools resolve before Phase 1:
```powershell
clang++ --version   # or cl / g++ --version
cmake --version
ninja --version
rustc --version
```

### B. Repo Hygiene Fix (`.gitignore`)
- `.gitignore` currently does **not** ignore `target/` (Cargo build artifacts) or `build/` (future CMake output). Add both first before any commits.

---

## 2. Current `Liate` Codebase Audit (`2026-12-16`)

Measured excluding `node_modules/`, `.git/`, `target/`, `dist/`, `bin/`, and `.liate/`:

| Directory | Files | Bytes | Current Role |
|---|---:|---:|---|
| `src/` | 125 | 1,700,596 B | `1,007,329 B` is `src/core/liate.wasm` + **~693 KB TypeScript** |
| `sdk/python/` | 28 | 281,539 B | Python SDK (`openliate`; remaining ~122 KB under `sdk/` is build output) |
| `tests/` | 12 | 181,146 B | `bun test` suite (`104 pass, 0 fail`) |
| `hub/` | 60 | 172,416 B | Reference `agent.json`, `agent.ts`, `agent.py`, `SKILL.md` agents |
| `docs/` | 42 | 157,458 B | Documentation |
| `benchmark/` | 23 | 97,266 B | Benchmark suites & reports |
| `rust/` | 17 | 91,050 B | Separate `rust/aum`, `rust/om`, `rust/bindings-wasm`, `rust/cli` (`1.21 MB` `dist/cli/liate.exe`) |
| `scripts/` | 7 | 24,449 B | Build/release/publish `.mjs` helpers |

### Breakdown Inside `src/layers/` (`491,916 B` across 94 files — **71% of TS source**)

| Subfolder | Files | Bytes | Largest Modules Moving to `cpp/` |
|---|---:|---:|---|
| `src/layers/agent/` | 30 | 268,063 B | `multi-agent.ts` (38.4 KB), `harness/agent.ts` (33.3 KB), `framework.ts` (22.8 KB), `react.ts` (16.6 KB), `plan.ts` (14.7 KB), `dag.ts` (13.3 KB), `graph.ts` (11.5 KB), `durable.ts` (11.1 KB), `executor.ts`, `workflow.ts`, `step.ts`, `a2a/`, `eval/`, `skills/`, `versioning/` |
| `src/layers/llm/` | 24 | 77,131 B | `client/chat.ts` (20.2 KB), 12 provider modules + `registry.ts`, `transport/sse.ts`, `transport/fetch.ts`, `normalize.ts`, `router.ts` |
| `src/layers/integration/` | 21 | 69,038 B | Memory (`sqlite`, `postgres`, `file-json`, `in-memory`), knowledge (`pgvector`, `pinecone`, `local-files`, `embeddings`), connectors (`http-api`, `webhook`), repo (`github-api`, `local-git`) |
| `src/layers/tools/` | 13 | 46,760 B | Built-ins (`fs.ts` 12.1 KB, `math`, `datetime`), `registry/resolver.ts` (11.9 KB), MCP (`http`, `stdio`, `client`, `server`), `api/` |
| `src/layers/environment/` | 6 | 30,924 B | `logs.ts` (12.7 KB), `telemetry/tracer.ts` (8.0 KB), `sandbox/guard.ts` (4.5 KB), `env/loader.ts` (2.9 KB) |
| `src/core/` (TS) | 9 | ~87.4 KB | `schema.ts`, `om.ts`, `rust-bridge.ts`, `aum.ts`, `spec.ts`, `fs.ts`, `version.ts`, `aum-schema.ts`, `sqlite.ts` |
| `src/cli/`, `runtime/`, `routes/` | 19 | ~100.0 KB | CLI commands, `wasm.ts`, `cron.ts`, `state.ts`, `hono.ts`, HTTP route handlers |

---

## 3. Target 3-Layer Architecture

### Layer 1: Rust Parser & Guardrail Core (`rust/` — **Keep Separate**)
- **`rust/aum`**: TS/JS AST parsing (`oxc_parser`), SemVer range checks, DAG cycle/topology validation. **Keep strictly separate from `rust/om`.**
- **`rust/om`**: Secret/key redaction, strict JSON/schema extraction, durable checkpoint hashing, max-step/harness validation.
- **`rust/ffi`** *(New crate)*: Exports flat `extern "C"` C symbols (`aum_*`, `om_*`) + generated `liate_rust_core.h`, building `libliate_rust_core` (`staticlib` / `cdylib`) for direct linking into C++ (zero WASM boundary overhead on native hosts).
- **`rust/bindings-wasm`**: Retained for browser/edge WASM targets.

### Layer 2: C++23 OOP Runtime Engine (`cpp/` — **Headline Repo Language**)
```text
cpp/
├── CMakeLists.txt
├── include/liate/
│   ├── c_api.h             # Flat C ABI for TS, Python, Go, Java, C#, Swift
│   ├── agent.hpp           # Liate base class (L, I, A, T, E) + virtual hooks
│   ├── orchestrator.hpp    # Step, Workflow, DAG, Graph, Plan, MultiAgent
│   ├── llm.hpp             # Provider router + SSE streaming
│   ├── tools.hpp           # ToolRegistry, builtins, MCP HTTP/stdio
│   ├── memory.hpp          # SQLite / file-json / vector / checkpoint store
│   └── runtime.hpp         # Telemetry, sandbox, cron, HTTP server
├── src/
│   ├── c_api.cpp
│   ├── rust_bridge.cpp     # Calls libliate_rust_core.a (aum + om) directly
│   ├── agent/              # ReActLoop, harness, A2A, eval, skills, versioning
│   ├── orchestration/      # DAG/Graph/Plan/MultiAgent (OS thread-pool fan-out)
│   ├── llm/                # Provider registry + HTTPS/SSE client
│   ├── tools/              # fs, math, datetime, MCP HTTP & stdio pipes
│   ├── integration/        # SQLite, file-json, HTTP connectors
│   └── runtime/            # HTTP routes, cron scheduler, tracer, redaction
├── cli/
│   └── main.cpp            # Native liate / liate.exe CLI
└── tests/
    └── ...                 # CTest unit & integration tests
```

### Layer 3: Thin OOP SDKs + Edge Compatibility
- **TypeScript (`src/`, `@openliate/liate`):** Shrinks from ~693 KB to thin `class Agent extends Liate` OOP classes + BYOF adapters (Mastra, LangGraph, Vercel AI SDK) calling `c_api.h` via `bun:ffi` / N-API / `wasm32`.
- **Python (`sdk/python/`, `openliate`):** Shrinks from ~281 KB to thin `class Agent(Liate)` OOP classes + Python tool/framework callbacks calling `c_api.h` via `ctypes` / `nanobind`.
- **Edge / `Liate-Platform` Compatibility:** Keep `src/runtime/hono.ts` working cleanly as a single-script ESM bundle for `Liate-Platform/server/routes/cloudflare.ts` until `wasm32` + multipart WASM Worker deployment is switched over.

---

## 4. What C++ Changes vs. Current Stack

1. **Kills 3-Way Duplication:** `src/layers/`, `sdk/python/`, and `rust/cli/` stop re-implementing ReAct loops, provider routers, MCP HTTP clients, memory stores, and multi-agent orchestration separately.
2. **True Native OOP & RAII:** `Liate`, `Step`, `Workflow`, and `MultiAgent` become first-class C++ classes with deterministic destructors for SQLite handles, HTTP pools, and MCP stdio child processes.
3. **In-Process Rust Calls + True OS Threading:** Parallel DAG nodes and `MultiAgent` modes (`parallel`, `debate`, `consensus`, `supervisor`) run across real OS threads without Python's GIL or single-threaded JS/WASM copies.
4. **Enterprise Cross-Language Standard:** One audited engine (`liate.dll` / `libliate.so` / `libliate.dylib` + `c_api.h`) enforces `om` + `aum` rules identically across C++, TS, Python, CLI, and future Go/Java/C# SDKs.
5. **Repo Positioning:** GitHub language stats on `escvinod/liate` shift cleanly to **C++ (#1)** backed by **Rust (#2)**.
6. **Honest Tradeoff:** HTTPS latency to LLM APIs (`700–2700 ms`) remains network-bound, so C++ wins on cold-start, RAM footprint, concurrency, orchestration overhead, and cross-language reuse — plus requires CMake cross-compilation in CI.

---

## 5. Phased Execution Plan

### Phase 0 — Prep
- [x] Verify Windows C++ compiler (`g++` UCRT64), `cmake`, and `ninja`.
- [x] Ensure `target/` and `build/` are ignored in `.gitignore`.

### Phase 1 — `rust/ffi` + `rust/mcp` + `cpp/` Skeleton
- [x] Create `rust/ffi` exposing `extern "C"` functions from `rust/aum`, `rust/om`, and `rust/mcp` (keeping crates strictly separate) + `liate_rust_core.h`.
- [x] Wrap official Tier-1 Rust `rmcp` crate in `rust/mcp` for stateless MCP v2 client connectivity (`stdio` + Streamable HTTP).
- [x] Scaffold `cpp/CMakeLists.txt`, `cpp/include/liate/agent.hpp` (`liate::Agent` OOP base class), `cpp/include/liate/c_api.h`, and `ctest` tests linking `liate_rust_core`.

### Phase 2 — 5-Layer C++23 Engine Port (`cpp/src/`)
- [x] Layer `[E]` Environment: `dotenv`, `SandboxGuard`, `liate_fs`, redacted `logs`, and `gen_ai.*` `Tracer`.
- [x] Layer `[L]` LLM: dynamic env-based provider routing (zero hardcoded fallbacks), WinHTTP/HTTPS client, and SSE stream parser.
- [x] Layer `[I]` & `[T]` Integration & Tools: SQLite + file memory, knowledge search, connectors, builtins (`fs`, `math`, `datetime`), and Rust `rmcp` MCP bridge (`tools` map + `"*"` wildcard filter).
- [x] Layer `[A]` Agent & Runtime: `ReActLoop`, `Step`/`Workflow`/`DAG`/`Graph`/`Plan`/`MultiAgent`, SQLite `CheckpointStore`/`DurableRunStore`, `EvalRunner`, `A2A`, `CronScheduler`, and native `HttpServer`.
- [x] Parity check against `hub/` reference agents (real live API runs on `sarvam-agent` and `cold-chain-agent`).

### Phase 3 — Native CLI, Shared DLL & Python/TS Bridges
- [x] Build native C++ CLI (`dist/cli/liate.exe` + `build/cpp/liate_cpp.exe`) and shared library (`liate.dll` staged via `bun run build:cpp` into `dist/cpp/`).
- [x] Remove duplicate `rust/cli` (`liate-cli`), `temp/`, and redundant Bun `--compile` scripts (`build:cli`, `build:cli:rust`, `build:compile`, `compile`) from `package.json` & `Cargo.toml`.
- [x] Wire Python (`sdk/python/src/liate/_cpp_bridge.py` + `orchestration/dag.py` `validate_dag`) and TypeScript (`src/core/cpp-bridge.ts`) to `liate.dll` while keeping Cloudflare Edge `src/runtime/hono.ts` / `wasm.ts` unaffected.
- [ ] Tier 2–3 cutover: route native TS MCP stdio via `rust/mcp` (`rmcp`) to drop `@modelcontextprotocol/*`, migrate Python `om.py`/`logs.py`/`orchestration/*.py` onto `_cpp_bridge.py`, and remove duplicate TS `src/layers/` once Edge moves to `wasm32` multipart Workers.

### Phase 4 — Cross-Platform CI & Edge `wasm32`
- [ ] Add GitHub Actions matrix (`win32-x64`, `linux-x64`, `linux-arm64`, `darwin-arm64`, `wasm32`).
- [ ] Wire `wasm32` C++/Rust build + update `Liate-Platform/server/routes/cloudflare.ts` multipart Worker upload if moving Edge off JS-only runtime.
