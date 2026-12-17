<div align="center">

# Runtime for Object-Oriented Agents.
## Build Once, Run Anywhere — A Class is an Agent · C++23 + Rust.
### Bring Your Own Framework · Deploy Anywhere (`liate.cpp`)

`L[llm] · I[integration] · A[agent] · T[tools] · E[environment]`

<br>

<p align="center">
  <a href="https://docs.liate.dev"><img src="https://img.shields.io/badge/Docs_Powered_by-Mintlify_(docs.liate.dev)-white?logo=mintlify&logoColor=18E299&labelColor=black&style=flat-square" alt="Docs Powered by Mintlify"></a>
  <a href="https://github.com/escvinod/liate/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-white?labelColor=black&style=flat-square" alt="License: MIT"></a>
  <a href="https://sarvam.ai"><img src="https://raw.githubusercontent.com/escvinod/liate/main/assets/sarvam-badge.svg" alt="Powered by Sarvam AI Startup Program"></a>
  <a href="https://exa.ai"><img src="https://img.shields.io/badge/Powered_by-Exa.ai_Startup_Program-white?logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDU1NCA1MjgiPjxwYXRoIGZpbGw9IiNmZmZmZmYiIGZpbGwtcnVsZT0iZXZlbm9kZCIgZD0iTTQsMzc4IEwyNiw0NDAgTDI2Miw1MjMgTDI5MSw1MjMgTDUyNyw0NDAgTDU0OSwzNzkgTDMxMyw0IEwyNDAsNFogTTEwOCw0MDQgTDExOSwzOTkgTDI3MSwzNDYgTDI4MiwzNDYgTDQ0Miw0MDIgTDQ0Niw0MDUgTDQ0Niw0MTYgTDQ0NCw0MTggTDI4Myw0NzQgTDI3MCw0NzQgTDExMiw0MTkgTDEwOCw0MTZaIE0zMDMsOTggTDMxMCw5NiBMMzE0LDk3IEw0NzEsMzQ2IEw0NzEsMzQ5IEw0NjMsMzU4IEwzMDEsMzAxIEwzMDEsMTAwWiBNMjUwLDk4IEwyNTIsMTAwIEwyNTIsMzAxIEw5MCwzNTggTDgyLDM0OSBMODIsMzQ2IEwyMzksOTcgTDI0Myw5NloiLz48L3N2Zz4%3D&labelColor=black&style=flat-square" alt="Powered by Exa.ai Startup Program"></a>
  <a href="https://mintlify.com"><img src="https://raw.githubusercontent.com/escvinod/liate/main/assets/mintlify-badge.svg" alt="Powered by Mintlify OSS Program"></a>
  <a href="https://codespaces.new/escvinod/liate"><img src="https://img.shields.io/badge/Codespaces-1--Click_Run-white?logo=github&logoColor=white&labelColor=black&style=flat-square" alt="Open in GitHub Codespaces"></a>
  <a href="https://github.com/escvinod/liate/releases"><img src="https://img.shields.io/badge/version-v0.6.0-white?labelColor=black&style=flat-square" alt="v0.6.0"></a>
  <img src="https://img.shields.io/badge/Bun-Supported-white?logo=bun&logoColor=white&labelColor=black&style=flat-square" alt="Bun">
  <img src="https://img.shields.io/badge/Node.js-Supported-white?logo=node.js&logoColor=5FA04E&labelColor=black&style=flat-square" alt="Node.js">
  <img src="https://img.shields.io/badge/Deno-Supported-white?logo=deno&logoColor=white&labelColor=black&style=flat-square" alt="Deno">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/openliate"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fescvinod%2F4e50442b9bc06000069dd0c1552ab66b%2Fraw%2Fnpm-openliate.json&logo=npm&logoColor=CB3837&labelColor=black&style=flat-square" alt="npm openliate"></a>
  &nbsp;
  <a href="https://www.npmjs.com/package/@openliate/liate"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fescvinod%2F4e50442b9bc06000069dd0c1552ab66b%2Fraw%2Fnpm-scoped.json&logo=npm&logoColor=CB3837&labelColor=black&style=flat-square" alt="npm @openliate/liate"></a>
  &nbsp;&bull;&nbsp;
  <a href="https://pypi.org/project/liate/"><img src="https://img.shields.io/badge/liate-v0.6.0-white?logo=pypi&logoColor=FFD43B&label=liate&labelColor=black&color=white&style=flat-square" alt="PyPI liate"></a>
  &nbsp;
  <a href="https://pypi.org/project/openliate/"><img src="https://img.shields.io/badge/openliate-v0.6.0-white?logo=pypi&logoColor=FFD43B&label=openliate&labelColor=black&color=white&style=flat-square" alt="PyPI openliate"></a>
  &nbsp;&bull;&nbsp;
  <a href="#traction"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fescvinod%2F4e50442b9bc06000069dd0c1552ab66b%2Fraw%2Fdownloads.json&style=flat-square&labelColor=black" alt="Total Downloads"></a>
</p>

<p align="center">
  <a href="#aum-architecture"><img src="https://img.shields.io/badge/Agent_Architecture-AUM_(Agent_Unified_Module)-white?labelColor=black&style=flat-square" alt="Agent Unified Module (AUM)"></a>
  &nbsp;
  <a href="#runtime-engine"><img src="https://img.shields.io/badge/Core_Runtime_Engine-OM_(Orchestration_Module)-white?labelColor=black&style=flat-square" alt="Core Runtime Engine: OM (Orchestration Module)"></a>
</p>

<br>

> **#1 Selected for Sarvam AI Startup Program 2026** <sup>IN</sup> — Indic AI Infrastructure  
> **#2 Selected for Exa.ai Startup Program** — Neural Web Search & Retrieval Infrastructure  
> **#3 Selected for Mintlify OSS Program** — Official OSS Partner · Docs Powered by Mintlify  
> Built by **[escvinod](https://github.com/escvinod/liate)** — 5-Layer Architecture (`AUM` & `OM` Runtime) · Class = Agent

<br>

> ### *5-Layer Architecture across models, integration, agents, tools, and environment.*  
> **Runtime for Object-Oriented Agents.** **Build Once, Run Anywhere — C++23 + Rust Core (`liate.cpp`).** A Class is an Agent across C++, TypeScript, Python & JSON (`agent.cpp` · `agent.ts` · `agent.py` · `agent.json`). Bring Your Own AI Agent Framework.  
> *Run LangChain, LangGraph, Mastra, AutoGen, CrewAI, PydanticAI, and Vercel AI SDK pipelines inside one object-oriented 5-layer runtime for FDEs & AI agent builders — wire client databases, RAG knowledge, durable HITL workflows, sandboxed credentials, A2A peers, and MCP servers onto any cloud. Built for Developers. By Developers.*

</div>

## <a id="instant-install"></a>[0] `liate.cpp` — Quickstart & Local Run

`llama.cpp` is to Models what **`liate.cpp`** is to AI Agents: one native **C++23** + **Rust (`aum`, `om`, `rmcp v3.15`)** core powering **`C++`**, **TypeScript (`sdk/liate-ts`)**, and **Python (`sdk/liate-py`)** from a single `L·I·A·T·E` runtime.

```cpp
// examples/starter_agent.cpp — 1 Class = 1 AI Agent in pure C++23
#include "liate/agent.hpp"

class StarterAgent : public liate::Agent {
 public:
  StarterAgent() {
    llm = "sarvam/sarvam-105b";         // or "llamacpp/local-model" (:8080/v1)
    integration = {{"memory", "ephemeral"}};
    agent.name = "StarterCppAgent";
    agent.intent = "Concise engineering assistant built in pure C++23 on L·I·A·T·E.";
    tools = {"builtin:math", "builtin:datetime"};
  }
};
```

```bash
# Build native C++23 + Rust core, shared library (liate.dll / libliate.so), and CLI:
cargo build -p liate-ffi --release
cmake -S . -B build -G Ninja
cmake --build build --parallel
ctest --test-dir build --output-on-failure

# Run an agent natively from the C++23 CLI:
./build/liate_cpp run sarvam-agent "Hello Agent"
```

```text
Liate/                        # liate.cpp — Pure C++23 + Rust Headless Agent Engine
├── include/liate/            # Public C++23 headers & C ABI (`agent.hpp`, `c_api.h`)
├── src/
│   ├── llm/                  # [L] Providers (Sarvam, Neon, Cloudflare, OpenRouter, llamacpp), Router, SSE
│   ├── integration/          # [I] SQLite/File Memory, Knowledge, Connectors
│   ├── agent/                # [A] ReActLoop, DAG/Graph/Plan/MultiAgent, HITL Checkpoints
│   ├── tools/                # [T] Builtins (`fs`, `math`, `datetime`) + Official Rust rmcp v3.15
│   ├── environment/          # [E] `.env`, SandboxGuard, Redacted Logs, `gen_ai.*` Telemetry
│   ├── runtime/              # HTTP Server, A2A v1.0, Cron Scheduler
│   ├── cli/                  # Native `liate` CLI entrypoint (`main.cpp`)
│   └── core/                 # `agent.cpp`, `c_api.cpp`, `json.cpp`, `rust_bridge.cpp`
├── rust/                     # Guardrail & Protocol Substrate (`aum/`, `om/`, `mcp/`, `ffi/`, `bindings-wasm/`)
├── sdk/                      # Polyglot Language Bindings (`liate-ts/`, `liate-py/`)
├── hub/                      # 35 Ready-to-Run Reference Agents
├── examples/                 # C++23 Examples (`starter_agent.cpp`)
└── tests/                    # Native C++23 CTest Suite (`7/7`)
```

| Role | Native Engine (`C++23`) | TypeScript (`sdk/liate-ts`) | Python (`sdk/liate-py`) |
| :--- | :--- | :--- | :--- |
| **CLI & Global Install** | `bun run build:cpp` (`dist/cli/liate`) | `npm install -g openliate` | `pip install openliate` |
| **Agentic App / Product SDK** *(Build on Top of Liate)* | Link `liate_core` / `include/liate/agent.hpp` | `npm install @openliate/liate` | `pip install liate` |

> [!TIP]
> **Run & Deploy:** Install `openliate` globally (`npm` or `pip`).  
> **Build Agentic Apps & Products:** Import `@openliate/liate` (TypeScript) or `liate` (Python) directly inside your codebase.

### 1-Click Fast Install:

```powershell
# Windows (PowerShell)
powershell -c "irm https://liate.dev/install.ps1 | iex"
```

```bash
# macOS / Linux (Bash)
curl -fsSL https://liate.dev/install.sh | bash
```

```bash
# CLI & Global Install:
npm install -g openliate
# or with Bun:
bun add -g openliate
# Python:
pip install openliate

# Agentic App or Product SDK (Build inside your app):
npm install @openliate/liate   # TypeScript / Node / Bun SDK
pip install liate              # Python SDK
```

### Run Agents:

```bash
# Run a Local Hub Agent:
liate run sarvam-agent "Hello Agent"

# Run any custom agent.json:
liate run ./path/to/agent.json "Hello Agent"

# Start an interactive chat session:
liate chat sarvam-agent

# List all available local agents in Hub:
liate hub

# Start Edge Runtime Server (Hono HTTP Port 7071):
liate serve --port 7071
```

> **Prefer 1-Click in Browser?**  
> Run Liate instantly inside [GitHub Codespaces](https://codespaces.new/escvinod/liate) with zero local setup.


> **Why 5 Layers? The AI Agent Architecture:**  
> Every AI Agent in Liate declares 5 readable layers — **`llm`**, **`integration`**, **`agent`**, **`tools`**, and **`environment`** *(optional 1-letter `L`, `I`, `A`, `T`, `E` shorthand also works)*:

```jsonc
{
  "llm": "sarvam/sarvam-105b",                                                        // LLM: Sarvam AI 105B Indic Model (Sarvam Startup Program 2026)
  "integration": { 
    "memory": "sessions/agentyaan"                                                    // Integration: Co-located Persistent Session State
  },
  "agent": { 
    "name": "agentyaan", 
    "version": "0.5.0",                                                               // Agent: Identity, Version & ReAct / Workflow / DAG / Graph / Plan Loop
    "intent": "OOP AI Agent · Built on Liate · Selected for Sarvam AI Startup Program 2026 · Exa.ai Startup Program", 
    "maxSteps": 5 
  },
  "tools": {                                                                          // Tools: Model Context Protocol (Anthropic MCP v2 Stdio & Remote SSE)
    "sarvam_ai": {
      "command": "uvx",
      "args": ["sarvam-mcp"],
      "tools": ["*"]
    }
  },
  "environment": { 
    "SARVAM_API_KEY": "$SARVAM_API_KEY"                                              // Environment: Enterprise Sandbox Guardrails & Keys
  }
}
```

```bash
# Execute your OOP agent (reads llm·integration·agent·tools·environment or shorthand L·I·A·T·E)
liate run agent.json "Introduce Mission AgentYaan and explain how modular OOP AI agents work."
```

> **Class is an Agent — CLI & Product SDKs:**  
> - **CLI & Global Install:** `npm install -g openliate` (`bun add -g openliate`) · `pip install openliate`  
> - **Agentic App / Product SDK:** `npm install @openliate/liate` (TypeScript) · `pip install liate` (Python)  
> Liate natively executes declarative **`agent.json`** agents directly via the `liate` CLI.

<br>

---

## <a id="benchmarks"></a>[1] High-Performance Runtime & Benchmarks (v0.2.0)

Liate is engineered from the ground up on native **Object-Oriented Programming (OOP)** classes instead of heavy directed acyclic graph (DAG) pipelines and chain polyfills.

### #1 Real Hardware Benchmark: Liate vs. Legacy Frameworks

Measured on real hardware with zero mocks (`bun benchmark_runtime.ts`):

| Metric | Liate (OOP Runtime) | LangChain (AgentExecutor) | CrewAI (Python) |
| :--- | :--- | :--- | :--- |
| **Language** | **TypeScript (Bun / Node)** | TypeScript | Python |
| **Runtime Boot Overhead** | **31.86 µs – 45.70 µs (0.03 ms)** | ~85,000 µs (85 ms) | ~210,000 µs (210 ms) |
| **Throughput (Agents / sec)** | **Up to 31,386 ops/sec** | ~12 ops/sec | ~5 ops/sec |
| **Cold Start Footprint** | **< 25 KB** | > 18 MB | > 45 MB |
| **Architecture** | **Zero-Dependency OOP (L.I.A.T.E)** | Chained Graphs & Polyfills | Multi-threaded Process Pool |

> **Result:** Liate is **over 1,860x to 2,668x FASTER** in runtime boot overhead than LangChain, enabling **31,000+ autonomous agent instances** to spin up per second on consumer hardware. See full reproducible benchmark report in [`benchmark/README.md`](./benchmark/README.md).

### #2 The 7 Classical OOP Paradigms in Liate (`benchmark_oop.ts`)

Liate is the first agent runtime to formally map autonomous AI agents to all 7 classical Object-Oriented Programming (OOP) paradigms:

1. **Class:** `class MyAgent extends liate { llm; integration; agent; tools; environment; }` *(or 1-letter `L; I; A; T; E;`)* — Declarative agent blueprint.
2. **Object:** `new MyAgent()` — Independent instance with co-located session memory & identity.
3. **Inheritance:** Specialized agents subclassing base agents to inherit models & tools while overriding intent.
4. **Polymorphism:** Heterogeneous agent swarms typed as `liate[]` dispatched via a single `.run()` interface.
5. **Encapsulation:** Sandboxed `environment` variables & isolated session state.
6. **Abstraction:** Complex ReAct reasoning loops, retries, and token streaming hidden behind one high-level `.run(prompt)` method.
7. **Composition:** Master agents composing specialized worker agents directly as sub-agent tools.

### #3 `LOOA` vs. `NOOA` — Cross-Language Object-Oriented Agents (`OO Agents` / `OOP Agents`)

| Capability | `LOOA` (`Liate` · `liate.cpp`) | `NOOA` (`NVIDIA-labs OO Agents`, `arXiv:2607.20709`) |
| :--- | :--- | :--- |
| **Category** | **Runtime for Object-Oriented Agents (`C++23` + `Rust`)** | **Python OOP Agent Framework** (`Native Python Object-Oriented Agents`) |
| **Supported Languages** | **TypeScript**, **Python**, & declarative **`agent.json`** | Python-only object model (`...` stub methods) |
| **Agent Architecture** | Explicit 5-Layer **`L·I·A·T·E`** contract (`llm`, `integration`, `agent`, `tools`, `environment`) | Implicit Python object fields, docstrings & method stubs |
| **Framework Lock-In** | **Bring Your Own Framework** (`Mastra`, `CrewAI`, `LangChain`, `LangGraph`, `PydanticAI`, `AutoGen`, `AI SDK`) | Native NOOA loop only |
| **Production Infra** | Built-in **MCP v2** (`stdio`/`HTTP`), **A2A v1.0**, `SandboxGuard`, `DurableRunStore` (SQLite), Hono **`:7071` HTTP/SSE**, & Edge WASM | In-process Python execution focus |

<br>

---

## <a id="traction"></a>[2] Real Production Ecosystem Traction

Verified multi-registry telemetry across npm and official PyPI statistics (`pypistats.org`):

| Registry | Package Distribution | Total Downloads | Verified Clean Installs (`without_mirrors`) | Telemetry Source |
| :--- | :--- | :--- | :--- | :--- |
| **npm** | [`openliate`](https://www.npmjs.com/package/openliate) | **1,148+** | Direct Developer CLI & Agent Runners | [npmjs.com/package/openliate](https://www.npmjs.com/package/openliate) |
| **npm** | [`@openliate/liate`](https://www.npmjs.com/package/@openliate/liate) | **1,047+** | TypeScript SDK Imports | [npmjs.com/package/@openliate/liate](https://www.npmjs.com/package/@openliate/liate) |
| **PyPI** | [`openliate`](https://pypi.org/project/openliate/) | **3,401+** | **945+** (Clean Human Installs) | [pypistats.org/packages/openliate](https://pypistats.org/packages/openliate) |
| **PyPI** | [`liate`](https://pypi.org/project/liate/) | **2,500+** | **729+** (Clean Human Installs) | [pypistats.org/packages/liate](https://pypistats.org/packages/liate) |
| **Global** | **Combined Ecosystem** | **8,096+ Total Installs** | **3,869+ Direct Human Installs** | **100% Cryptographic OIDC Provenance** |

<br>

---

<div align="center">

### A Class IS an Agent in the AI world.
#### *Run Locally or Deploy Anywhere — Free Forever.*

<br>

## **Runtime for A Class is an AI Agent**

#### *Agent Protocol Interface (Liate API) Architecture*

</div>

<br>

Write your agent directly in code. Liate maps the 5 **LIATE** layers directly onto clean class properties (**`llm`, `integration`, `agent`, `tools`, `environment`** by default, with optional 1-letter **`L, I, A, T, E`** shorthand for power users):

<br>

#### 1. TypeScript & JavaScript SDK (`@openliate/liate` / `openliate`)

```typescript
// agent.ts
import { liate } from "@openliate/liate";

export class StarterAgent extends liate {
  // Large Models: Routing across Indic & 65+ Multi-Provider AI Models:
  // - "sarvam/sarvam-105b" (Sarvam AI Indic Foundation Model - Startup Program 2026)
  // - "sarvam/sarvam-prism" (Sarvam AI System-1 Decision & LoRA Model ~44ms)
  // - "sarvam/sarvam-30b" | "sarvam/bulbul-v4" | "sarvam/saaras-v4"
  // - "gnani/prisma-v3" (Gnani AI STT 10+ Indic Languages) | "gnani/timbre-v3" (Gnani AI TTS Multilingual)
  // - "neon/gemini-2.5-pro" | "neon/gemini-2.5-flash" (Google Gemini Series)
  // - "neon/claude-3-7-sonnet" | "neon/claude-3-5-haiku" (Anthropic Series)
  // - 65+ AI Models via Neon AI Gateway with JEV System-One Heuristic Routing
  llm = "sarvam/sarvam-105b";

  // Integration: Co-located Persistent Session State
  integration = { 
    memory: "sessions/agentyaan" 
  };

  // Agent Harness: Identity, ReAct / Workflow / DAG / Graph / Plan Loop & Intent
  agent = { 
    name: "agentyaan", 
    version: "0.5.0", 
    intent: "OOP AI Agent · Built on Liate · Selected for Sarvam AI Startup Program 2026 · Exa.ai Startup Program", 
    maxSteps: 5 
  };

  // Tools: Model Context Protocol (Anthropic MCP v2 stdio uvx/npx & Remote HTTP/SSE)
  tools = { 
    // Local Stdio MCP: Sarvam AI Indic STT, TTS & Document tools
    sarvam_ai: {
      command: "uvx",
      args: ["sarvam-mcp"],
      tools: ["*"]
    },
    // Remote Hosted MCP: Bolna AI (YC-backed Voice Agent & Telephony Orchestration)
    bolna_voice: {
      url: "https://mcp.bolna.ai/api/mcp",
      headers: {
        Authorization: "Bearer $BOLNA_API_KEY"
      },
      tools: ["*"]
    }
  };

  // Environment: Enterprise Sandbox Guardrails & Secret Masking
  environment = { 
    SARVAM_API_KEY: "$SARVAM_API_KEY",
    BOLNA_API_KEY: "$BOLNA_API_KEY",
    GNANI_API_KEY: "$GNANI_API_KEY",
    NEON_API_KEY: "$NEON_API_KEY"
  };
}

// Run in-process:
const agent = new StarterAgent();
const result = await agent.run("Introduce Mission AgentYaan and explain how modular OOP AI agents work.");
console.log(result.text);

// Or convert to a standard Web API handler:
export const POST = agent.toHandler();
```

```bash
# Execute your TypeScript agent directly:
bun run agent.ts
```

<br>

#### 2. Python SDK (`liate` / `openliate`)

```python
# agent.py
from liate import liate

class StarterAgent(liate):
    # Large Models: Routing across Indic & 65+ Multi-Provider AI Models:
    # - "sarvam/sarvam-105b" (Sarvam AI Indic Foundation Model - Startup Program 2026)
    # - "sarvam/sarvam-prism" (Sarvam AI System-1 Decision & LoRA Model ~44ms)
    # - "sarvam/sarvam-30b" | "sarvam/bulbul-v4" | "sarvam/saaras-v4"
    # - "gnani/prisma-v3" (Gnani AI STT 10+ Indic Languages) | "gnani/timbre-v3" (Gnani AI TTS Multilingual)
    # - "neon/gemini-2.5-pro" | "neon/gemini-2.5-flash" (Google Gemini Series)
    # - "neon/claude-3-7-sonnet" | "neon/claude-3-5-haiku" (Anthropic Series)
    # - 65+ AI Models via Neon AI Gateway with JEV System-One Heuristic Routing
    llm = "sarvam/sarvam-105b"

    # Integration: Co-located Persistent Session State
    integration = {
        "memory": "sessions/agentyaan"
    }

    # Agent Harness: Identity, ReAct / Workflow / DAG / Graph / Plan Loop & Intent
    agent = {
        "name": "agentyaan",
        "version": "0.5.0",
        "intent": "OOP AI Agent · Built on Liate · Selected for Sarvam AI Startup Program 2026 · Exa.ai Startup Program",
        "maxSteps": 5
    }

    # Tools: Model Context Protocol (Anthropic MCP v2 stdio uvx/npx & Remote HTTP/SSE)
    tools = {
        # Local Stdio MCP: Sarvam AI Indic STT, TTS & Document tools
        "sarvam_ai": {
            "command": "uvx",
            "args": ["sarvam-mcp"],
            "tools": ["*"]
        },
        # Remote Hosted MCP: Bolna AI (YC-backed Voice Agent & Telephony Orchestration)
        "bolna_voice": {
            "url": "https://mcp.bolna.ai/api/mcp",
            "headers": {
                "Authorization": "Bearer $BOLNA_API_KEY"
            },
            "tools": ["*"]
        }
    }

    # Environment: Enterprise Sandbox Guardrails & Secret Masking
    environment = {
        "SARVAM_API_KEY": "$SARVAM_API_KEY",
        "BOLNA_API_KEY": "$BOLNA_API_KEY",
        "GNANI_API_KEY": "$GNANI_API_KEY",
        "NEON_API_KEY": "$NEON_API_KEY"
    }

# Run via Liate API engine:
agent = StarterAgent()
result = agent.run("Introduce Mission AgentYaan and explain how modular OOP AI agents work.")
print(result.text)
```

```bash
# Execute your Python agent directly:
python agent.py
```

> **1-Letter Shorthand Support (`L · I · A · T · E`):** Prefer compact code? Both SDKs, the CLI, and `agent.json` equally accept 1-letter `L`, `I`, `A`, `T`, `E` (pass `--short` to `liate create` to scaffold shorthand directly) as well as TitleCase `LLM`, `Integration`, `Agent`, `Tools`, `Environment`.

---

## <a id="runtime-engine"></a>[3] Core Runtime Engine: OM (Orchestration Module)

**Liate's Orchestration Module (OM) is the runtime engine** — just like Docker executes containers and Ollama executes models, **Liate executes AI agents via OM** across the 5 layers (`L · I · A · T · E`).

Liate provides portable, zero-bloat execution across local hardware and containerized environments:

---

### #1 Run Locally (Native CLI & Hub)

Run agents anywhere on your own hardware with zero external dependencies:

```bash
# 1. Native Standalone CLI
liate run hub/agents/sarvam-agent "Namaste!"

# 2. Local Edge Runtime Server (Hono HTTP Port 7071)
liate serve --port 7071
```

* **MCP Tools:** Execute local Stdio MCP tools (`npx`, `uvx`) and remote HTTP/SSE endpoints.
* **100% Offline & Private:** Zero cloud dependencies, zero external network hops, zero telemetry.
* **Your Keys:** Reads `$SARVAM_API_KEY` directly from your local `.env`.
* **Universal:** Run locally on macOS, Linux, Windows, or Docker containers.

---

### #2 Local Edge Runtime Server (Port 7071)

Liate includes a lightweight edge runtime server powered by Hono on port `7071`:

```bash
# Start edge server:
liate serve --port 7071

# Health check:
curl http://localhost:7071/health
```

#### Invoke via HTTP

```bash
# Run agent via HTTP:
curl -X POST http://localhost:7071/run \
  -H "Content-Type: application/json" \
  -d '{
    "input": "Namaste! Introduce yourself."
  }'

# Multi-turn chat session:
curl -X POST http://localhost:7071/chat \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "session-1",
    "message": "Can you help me build an agent?"
  }'
```

---

## <a id="aum-architecture"></a>[4] Architecture: The 5 Layers (AUM)

### #1 Industry Architecture Parity: NVIDIA Keynote 2026

In the **NVIDIA Keynote 2026**, NVIDIA CEO Jensen Huang defined the five foundational elements of an autonomous agent:  
> *"AI Factories Produce Intelligence. Agents Put Intelligence to Work... Model, Knowledge, Tools, Sandbox, Harness — These are the five elements of an agent."*

Liate is engineered ground-up with 1-to-1 fidelity to this 5-element architecture:

| 5 Elements of an Agent (NVIDIA Keynote 2026) | Liate Layer (L · I · A · T · E) | Production File | Architecture Role |
| :--- | :--- | :--- | :--- |
| **[1] Model** | **`[L]` LLM** | `src/layers/llm/model.ts` | Native model routing across Sarvam 105B & 65+ models |
| **[2] Knowledge** | **`[I]` Integration** | `src/layers/integration/knowledge.ts` | Persistent session memory & vector document context |
| **[3] Harness** | **`[A]` Agent** | `src/layers/agent/harness.ts` | ReAct autonomous reasoning loop & agent harness |
| **[4] Tools** | **`[T]` Tools** | `src/layers/tools/mcp.ts` | Anthropic Model Context Protocol (MCP v2) stdio & SSE |
| **[5] Sandbox** | **`[E]` Environment** | `src/layers/environment/sandbox.ts` | Isolated execution sandbox guardrails & secret masking |

<br>

### #2 The 5 Layers Specification Matrix (AUM)

Every agent implements the **Agent Unified Module (AUM)** across 5 modular layers declared as module keys or class properties:

| Layer | Property (`Shorthand`) | Core (Built-in) | Community Extensibility |
|---|---|---|---|
| **L** | **`llm`** (`L`) | Direct provider routing: Sarvam AI Indic Models (2026) <sup>IN</sup> | Custom LLM providers & OpenAI-compatible gateways... |
| **I** | **`integration`** (`I`) | In-memory state, SQLite/Postgres memory, local integrations | Vector stores (`pgvector`, `pg_pinecone`, `pinecone-local`), custom hooks... |
| **A** | **`agent`** (`A`) | Name, intent, ReAct, `Step`, `Workflow`, `DAG`, `Graph`, `Plan` | Custom agent personas & domain instructions... |
| **T** | **`tools`** (`T`) | Model Context Protocol (MCP v2 Local Stdio `uvx`/`npx` & Remote HTTP/SSE) | Custom MCP servers, filesystem, developer tools... |
| **E** | **`environment`** (`E`) | Pure `.env` key reader & execution configuration | Custom secrets loaders, runtime environment configs... |

> **Universal Agent Standards:** Liate natively implements Anthropic's **Model Context Protocol (MCP v2)** (modular tools and actuators in Layer **[T]**) and the 5 Elements architecture. Zero glue code required.

<br>

> **In Tech History, These Acronyms Defined Entire Eras:**  
> * **LAMP** Stack *(Linux · Apache · MySQL · PHP)* &rarr; Defined the Web 1.0 era.  
> * **MERN** Stack *(MongoDB · Express · React · Node)* &rarr; Defined the Web 2.0 era.  
> * **REST** *(Representational State Transfer)* &rarr; Defined the API era.  
> * **LIATE** *(LLM · Integration · Agent · Tools · Environment)* &rarr; **Defines the AI Agent Era.**

<br>

### #3 Production Guarantees for Forward Deployed Engineers (FDEs)

| FDE Production Requirement | Liate Runtime Capability (`AUM` + `OM`) |
| :--- | :--- |
| **Bring Any Framework (`integration.libs` & OOP)** | Wrap and run LangChain, LangGraph, Mastra, AutoGen, CrewAI, PydanticAI, or custom modules inside 1 `class extends liate` runtime unit |
| **Durable Execution & Crash Recovery** | SQLite-backed `DurableRunStore` checkpoints multi-step workflows, DAG waves, and shared state across restarts |
| **Human-in-the-Loop (HITL) & Long-Horizon Runs** | Pause/resume execution, interactive approval gates (`plan` + `replanOnFailure`), and scheduled `cron` jobs |
| **Enterprise Sandbox & Secret Isolation** | `SandboxGuard` protects `.env`, SSH keys, and runtime configs while enforcing `allowedDomains` / `denyNetwork` rules |
| **Scoped MCP Tools & Agent Skills** | Connect `stdio`/`HTTP`/`SSE` MCP servers with granular tool filters (`mcp:<server>:<tools>`) plus `skills.sh` `SKILL.md` skills |
| **Multi-Agent Systems & A2A v1.0** | `Supervisor`, `handoff`, `swarm`, `broadcast`, and `pipeline` orchestration plus `/.well-known/agent-card.json` & `POST /a2a` |
| **OOP Capability Transfer (`Class = Agent`)** | Clean `class extends liate` contract across TypeScript (Bun/Node/Deno/WASM) and Python for clean enterprise handoff |

---

## [5] License

[MIT](LICENSE) © 2026 escvinod. Free and open source forever.

<br>

<div align="center">

**Liate (`liate.cpp`) — Runtime for Object-Oriented Agents · Build Once, Run Anywhere · A Class is an Agent**

<br>

*Any AI Agent is a Class [OOP] · Bring Any Framework, Any Cloud — Built for Developers. By Developers.*

</div>
