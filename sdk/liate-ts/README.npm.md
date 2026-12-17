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
  <a href="https://www.npmjs.com/package/openliate"><img src="https://img.shields.io/badge/npm-v0.6.0-white?labelColor=black&style=flat-square" alt="npm: v0.6.0"></a>
  <a href="https://pypi.org/project/openliate/"><img src="https://img.shields.io/badge/pypi-v0.6.0-white?logo=pypi&logoColor=FFD43B&labelColor=black&style=flat-square" alt="PyPI: v0.6.0"></a>
  <img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fescvinod%2F4e50442b9bc06000069dd0c1552ab66b%2Fraw%2Fdownloads.json&style=flat-square&labelColor=black" alt="Total Downloads">
  <img src="https://img.shields.io/badge/Bun-Supported-white?logo=bun&logoColor=white&labelColor=black&style=flat-square" alt="Bun">
  <img src="https://img.shields.io/badge/Node.js-Supported-white?logo=node.js&logoColor=5FA04E&labelColor=black&style=flat-square" alt="Node.js">
  <img src="https://img.shields.io/badge/Deno-Supported-white?logo=deno&logoColor=white&labelColor=black&style=flat-square" alt="Deno">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/openliate"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fescvinod%2F4e50442b9bc06000069dd0c1552ab66b%2Fraw%2Fnpm-openliate.json&logo=npm&logoColor=CB3837&labelColor=black&style=flat-square" alt="npm openliate"></a>
  &nbsp;
  <a href="https://www.npmjs.com/package/@openliate/liate"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fescvinod%2F4e50442b9bc06000069dd0c1552ab66b%2Fraw%2Fnpm-scoped.json&logo=npm&logoColor=CB3837&labelColor=black&style=flat-square" alt="npm @openliate/liate"></a>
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

> **Runtime for Object-Oriented Agents.** **Build Once, Run Anywhere — C++23 + Rust Core (`liate.cpp`).** A Class is an Agent (`agent.ts` · `agent.py` · `agent.cpp` · `agent.json`). Bring Your Own AI Agent Framework.  
> *5-Layer Architecture across models, integration, agents, tools, and environment — run LangChain, LangGraph, Mastra, AutoGen, CrewAI, PydanticAI, and Vercel AI SDK inside one object-oriented runtime with client databases, durable HITL workflows, sandboxed credentials, A2A peers, and MCP servers on any cloud (`Class = Agent`).*

</div>

---

## [0] Installation

| Role | TypeScript / JavaScript | Python |
| :--- | :--- | :--- |
| **CLI & Global Install** | `npm install -g openliate` | `pip install openliate` |
| **Agentic App / Product SDK** *(Build on Top of Liate)* | `npm install @openliate/liate` | `pip install liate` |

> [!TIP]
> **Run & Deploy:** Install `openliate` globally (`npm` or `pip`).  
> **Build Agentic Apps & Products:** Import `@openliate/liate` (TypeScript) or `liate` (Python) directly inside your codebase.

```bash
# CLI & Global Install:
npm install -g openliate
# or with Bun:
bun add -g openliate

# Agentic App or Product SDK (Build inside your app):
npm install @openliate/liate
```

---

## [1] Quickstart: OOP AI Agent (`StarterAgent` / `agentyaan`)

Every agent is declared natively as a TypeScript class inheriting from `liate`, using readable `llm`, `integration`, `agent`, `tools`, `environment` properties *(or optional 1-letter `L · I · A · T · E` shorthand)* that map 1-to-1 to NVIDIA CEO Jensen Huang's 5 foundational agent elements:

```typescript
import { liate } from "openliate";
// or if using the org-scoped package:
// import { liate } from "@openliate/liate";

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

  // Integration & Memory Layer
  integration = { memory: "sessions/agentyaan" };

  // Agent Harness Layer (ReAct, Step, Workflow, DAG, Graph & Plan)
  agent = {
    name: "agentyaan",
    version: "0.5.0",
    intent: "OOP AI Agent · Built on Liate · Selected for India's Sarvam AI Startup Program 2026",
    maxSteps: 5
  };

  // Tools & MCP Layer (Stdio uvx/npx & Remote SSE)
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

  // Environment & Sandbox Layer
  environment = { 
    SARVAM_API_KEY: "$SARVAM_API_KEY",
    BOLNA_API_KEY: "$BOLNA_API_KEY",
    GNANI_API_KEY: "$GNANI_API_KEY",
    NEON_API_KEY: "$NEON_API_KEY"
  };
}

// Run the agent via the autonomous ReAct loop:
const agent = new StarterAgent();
const result = await agent.run("Introduce Mission AgentYaan and explain how modular OOP AI agents work.");
console.log(result.text);
```

---

## [2] Instant Run (Zero Install)

Run any agent directly without installation using `npx`:

```bash
npx openliate run agent.ts "Fetch https://liate.dev and summarize"
```

---

## [3] The 5 Layers (L · I · A · T · E)

### #1 Industry Architecture Parity: NVIDIA Keynote 2026

In the **NVIDIA Keynote 2026**, NVIDIA CEO Jensen Huang defined the five foundational elements of an autonomous agent:  
> *"AI Factories Produce Intelligence. Agents Put Intelligence to Work... Model, Knowledge, Tools, Sandbox, Harness — These are the five elements of an agent."*

Liate maps 1-to-1 to this 5-element architecture:

| 5 Elements of an Agent (NVIDIA Keynote 2026) | Liate Layer (L · I · A · T · E) | Production File | Architecture Role |
| :--- | :--- | :--- | :--- |
| **[1] Model** | **`[L]` Large Models** | `src/layers/llm/model.ts` | Native routing to Sarvam AI, Ollama & 65+ models |
| **[2] Knowledge** | **`[I]` Integration** | `src/layers/integration/knowledge.ts` | Persistent memory sessions & vector knowledge |
| **[3] Harness** | **`[A]` Agent Harness** | `src/layers/agent/harness.ts` | Autonomous ReAct loop with max-steps safeguards |
| **[4] Tools** | **`[T]` Tools & MCP** | `src/layers/tools/mcp.ts` | Anthropic Model Context Protocol (MCP v2) stdio & SSE |
| **[5] Sandbox** | **`[E]` Environment** | `src/layers/environment/sandbox.ts` | Sandboxed environment isolation & secure secret injection |

<br>

### #2 The 5 Layers Specification Matrix

*(1-letter shorthand `L`, `I`, `A`, `T`, `E` and TitleCase `LLM`, `Integration`, `Agent`, `Tools`, `Environment` are equally supported.)*

| Layer | Property (`Shorthand`) | Description |
| :--- | :--- | :--- |
| **`L`** | **`llm`** (`L`) | Universal dynamic routing across Sarvam AI, Groq, Ollama local (`localhost:11434/v1`), OpenRouter (469+ live models), Deepgram, Neon AI Gateway & Gnani AI. |
| **`I`** | **`integration`** (`I`) | Local SQLite / Postgres / Turso memory sessions, vector RAG (`pgvector`, `pg_pinecone`, `pinecone-local`), and shared state. |
| **`A`** | **`agent`** (`A`) | Autonomous ReAct loop, durable SQLite checkpoints, Human-in-the-Loop (HITL) `Plan`, `Workflow`, acyclic `DAG`, cyclic `Graph`, and multi-agent / A2A orchestration. |
| **`T`** | **`tools`** (`T`) | Native Anthropic Model Context Protocol (MCP v2) stdio and SSE clients (`mcp:<server>:<tools>` filtering), inline MCP tools, and HTTP API tools. |
| **`E`** | **`environment`** (`E`) | Sandboxed execution isolation (`SandboxGuard`, domain allowlists) and secure `$VAR` secret injection. |

### #3 `LOOA` vs. `NOOA` (`OO Agents` / `OOP Agents`)

While Python-only frameworks such as **`NOOA`** (`NVIDIA-labs OO Agents`, `arXiv:2607.20709`) model an agent as a single Python object, **`LOOA` (`OpenLiate`)** delivers cross-language **Object-Oriented Platform** across **`TypeScript`**, **`Python`**, and **`agent.json`** — pairing the 5 explicit `L·I·A·T·E` layers (`llm`, `integration`, `agent`, `tools`, `environment`) with `Bring Your Own Framework` (`Mastra`, `CrewAI`, `LangChain`, `LangGraph`, `PydanticAI`, `AI SDK`), `MCP v2`, `SandboxGuard`, `DurableRunStore`, A2A v1.0, `:7071` HTTP/SSE serving, and Edge WASM.

---

## [4] CLI Reference

| Command | Action |
| :--- | :--- |
| `openliate run [file] <prompt>` | Execute agent with a prompt |
| `openliate chat [file]` | Start interactive multi-turn REPL session |
| `openliate serve [--port]` | Launch high-performance Hono HTTP/SSE edge runtime |
| `openliate create <name>` | Scaffold a new agent project |
| `openliate hub` | List prebuilt agent templates |

---

## [5] Real Production Ecosystem Traction

| Registry | Package Distribution | Total Downloads | Telemetry Source |
| :--- | :--- | :--- | :--- |
| **npm** | [`openliate`](https://www.npmjs.com/package/openliate) | **1,148+** | Direct Developer CLI & Runners |
| **npm** | [`@openliate/liate`](https://www.npmjs.com/package/@openliate/liate) | **1,047+** | TypeScript SDK Imports |
| **PyPI** | [`openliate`](https://pypi.org/project/openliate/) | **945+** | Clean Human Python Installs (3,401+ total) |
| **PyPI** | [`liate`](https://pypi.org/project/liate/) | **729+** | Clean Human Python Installs (2,500+ total) |
| **Total** | **Combined Ecosystem** | **8,096+ Total Installs** | **Over 3,869+ Direct Human Installs** |

---

<div align="center">

**Liate (`liate.cpp`) — Runtime for Object-Oriented Agents · Build Once, Run Anywhere · A Class is an Agent**

<br>

**[Documentation](https://docs.liate.dev)** · **[Website](https://liate.dev)** · **[GitHub](https://github.com/escvinod/liate)**

<br>

*Any AI Agent is a Class [OOP] · Bring Any Framework, Any Cloud — Built for Developers. By Developers.*

</div>
