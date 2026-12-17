<div align="center">

# Runtime for Object-Oriented Agents.
## Build Once, Run Anywhere — A Class is an Agent · C++23 + Rust.
### Bring Your Own Framework · Deploy Anywhere (`liate.cpp`)

`llm · integration · agent · tools · environment`

<br>

<p align="center">
  <a href="https://docs.liate.dev"><img src="https://img.shields.io/badge/Docs_Powered_by-Mintlify_(docs.liate.dev)-white?logo=mintlify&logoColor=18E299&labelColor=black&style=flat-square" alt="Docs Powered by Mintlify"></a>
  <a href="https://github.com/escvinod/liate/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-white?labelColor=black&style=flat-square" alt="License: MIT"></a>
  <a href="https://sarvam.ai"><img src="https://raw.githubusercontent.com/escvinod/liate/main/assets/sarvam-badge.svg" alt="Powered by Sarvam AI Startup Program"></a>
  <a href="https://exa.ai"><img src="https://img.shields.io/badge/Powered_by-Exa.ai_Startup_Program-white?logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDU1NCA1MjgiPjxwYXRoIGZpbGw9IiNmZmZmZmYiIGZpbGwtcnVsZT0iZXZlbm9kZCIgZD0iTTQsMzc4IEwyNiw0NDAgTDI2Miw1MjMgTDI5MSw1MjMgTDUyNyw0NDAgTDU0OSwzNzkgTDMxMyw0IEwyNDAsNFogTTEwOCw0MDQgTDExOSwzOTkgTDI3MSwzNDYgTDI4MiwzNDYgTDQ0Miw0MDIgTDQ0Niw0MDUgTDQ0Niw0MTYgTDQ0NCw0MTggTDI4Myw0NzQgTDI3MCw0NzQgTDExMiw0MTkgTDEwOCw0MTZaIE0zMDMsOTggTDMxMCw5NiBMMzE0LDk3IEw0NzEsMzQ2IEw0NzEsMzQ5IEw0NjMsMzU4IEwzMDEsMzAxIEwzMDEsMTAwWiBNMjUwLDk4IEwyNTIsMTAwIEwyNTIsMzAxIEw5MCwzNTggTDgyLDM0OSBMODIsMzQ2IEwyMzksOTcgTDI0Myw5NloiLz48L3N2Zz4%3D&labelColor=black&style=flat-square" alt="Powered by Exa.ai Startup Program"></a>
  <a href="https://mintlify.com"><img src="https://raw.githubusercontent.com/escvinod/liate/main/assets/mintlify-badge.svg" alt="Powered by Mintlify OSS Program"></a>
  <a href="https://codespaces.new/escvinod/liate"><img src="https://img.shields.io/badge/Codespaces-1--Click_Run-white?logo=github&logoColor=white&labelColor=black&style=flat-square" alt="Open in GitHub Codespaces"></a>
  <a href="https://pypi.org/project/openliate/"><img src="https://img.shields.io/badge/pypi-v0.6.0-white?logo=pypi&logoColor=FFD43B&labelColor=black&style=flat-square" alt="PyPI: v0.6.0"></a>
  <img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fescvinod%2F4e50442b9bc06000069dd0c1552ab66b%2Fraw%2Fdownloads.json&style=flat-square&labelColor=black" alt="Total Downloads">
  <img src="https://img.shields.io/badge/Python-3.9%20%7C%203.10%20%7C%203.11%20%7C%203.12%20%7C%203.13%20%7C%203.14%20%7C%203.15-white?logo=python&logoColor=white&labelColor=black&style=flat-square" alt="Python 3.9+">
</p>

<p align="center">
  <a href="https://pypi.org/project/liate/"><img src="https://img.shields.io/badge/liate-v0.6.0-white?logo=pypi&logoColor=FFD43B&label=liate&labelColor=black&color=white&style=flat-square" alt="PyPI liate"></a>
  &nbsp;
  <a href="https://pypi.org/project/openliate/"><img src="https://img.shields.io/badge/openliate-v0.6.0-white?logo=pypi&logoColor=FFD43B&label=openliate&labelColor=black&color=white&style=flat-square" alt="PyPI openliate"></a>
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

> **Runtime for Object-Oriented Agents.** **Build Once, Run Anywhere — C++23 + Rust Core (`liate.cpp`).** A Class is an Agent (`agent.py` · `agent.ts` · `agent.cpp` · `agent.json`). Bring Your Own AI Agent Framework.  
> *5-Layer Architecture across models, integration, agents, tools, and environment — run LangChain, LangGraph, AutoGen, CrewAI, PydanticAI, and Mastra alongside client databases, durable HITL workflows, sandboxed credentials, A2A peers, and MCP servers on any cloud (`Class = Agent`).*

</div>

---

## [0] Installation

### #1 Primary Package
```bash
pip install openliate
```

### #2 SDK Alias Package
```bash
pip install liate
```

---

## [1] Quickstart: OOP AI Agent (`StarterAgent` / `agentyaan`)

Every agent is declared natively as a Python class inheriting from `liate` (or `Liate`), using readable `llm`, `integration`, `agent`, `tools`, `environment` attributes *(or optional 1-letter `L · I · A · T · E` shorthand)* mapping 1-to-1 to NVIDIA CEO Jensen Huang's 5 foundational agent elements:

```python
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

    # Integration & Memory Layer
    integration = {"memory": "sessions/agentyaan"}

    # Agent Harness Layer (ReAct, Step, Workflow, DAG, Graph & Plan)
    agent = {
        "name": "agentyaan",
        "version": "0.5.0",
        "intent": "OOP AI Agent · Built on Liate · Selected for India's Sarvam AI Startup Program 2026",
        "maxSteps": 5
    }

    # Tools & MCP Layer (Stdio uvx/npx & Remote SSE)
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

    # Environment & Sandbox Layer
    environment = {
        "SARVAM_API_KEY": "$SARVAM_API_KEY",
        "BOLNA_API_KEY": "$BOLNA_API_KEY",
        "GNANI_API_KEY": "$GNANI_API_KEY",
        "NEON_API_KEY": "$NEON_API_KEY"
    }

# Run the agent via the autonomous ReAct loop:
agent = StarterAgent()
result = agent.run("Introduce Mission AgentYaan and explain how modular OOP AI agents work.")
print(result.text)
```

> **1-Letter Shorthand Support:** You can also declare `L`, `I`, `A`, `T`, `E` (or `LLM`, `Integration`, `Agent`, `Tools`, `Environment`) identically on any Python `liate` class.

---

## [2] The 5 Layers (L · I · A · T · E)

### #1 Industry Architecture Parity: NVIDIA Keynote 2026

In the **NVIDIA Keynote 2026**, NVIDIA CEO Jensen Huang defined the five foundational elements of an autonomous agent:  
> *"AI Factories Produce Intelligence. Agents Put Intelligence to Work... Model, Knowledge, Tools, Sandbox, Harness — These are the five elements of an agent."*

Liate maps 1-to-1 to this 5-element architecture:

| 5 Elements of an Agent (NVIDIA Keynote 2026) | Liate Layer (L · I · A · T · E) | Production File | Architecture Role |
| :--- | :--- | :--- | :--- |
| **[1] Model** | **`[L]` LLM** | `src/layers/llm/model.ts` | Native provider routing for Sarvam AI & 65+ models |
| **[2] Knowledge** | **`[I]` Integration** | `src/layers/integration/knowledge.ts` | Co-located session memory & vector knowledge context |
| **[3] Harness** | **`[A]` Agent** | `src/layers/agent/harness.ts` | Autonomous ReAct reasoning loop & intent declaration |
| **[4] Tools** | **`[T]` Tools** | `src/layers/tools/mcp.ts` | Anthropic Model Context Protocol (MCP v2) stdio & SSE |
| **[5] Sandbox** | **`[E]` Environment** | `src/layers/environment/sandbox.ts` | Secrets management, API key masking & sandbox guardrails |

<br>

### #2 The 5 Layers Specification Matrix

| Layer | Property (`Shorthand`) | Description |
| :--- | :--- | :--- |
| **`L`** | **`llm`** (`L`) | Native provider routing for Sarvam AI (105B Reasoning, Bulbul TTS, Saaras STT), Groq, Ollama, OpenRouter, Deepgram, Neon AI Gateway, and OpenAI endpoints. |
| **`I`** | **`integration`** (`I`) | Co-located SQLite / Postgres / Turso session memory, database state persistence, and vector RAG knowledge context. |
| **`A`** | **`agent`** (`A`) | Autonomous ReAct reasoning loop, durable execution checkpoints, Human-in-the-Loop (HITL) `Plan`, `Workflow`, acyclic `DAG`, cyclic `Graph`, and multi-agent / A2A orchestration. |
| **`T`** | **`tools`** (`T`) | Model Context Protocol (Anthropic MCP v2 stdio `uvx`/`npx` & HTTP/SSE transports with tool scoping) plus local Python callables. |
| **`E`** | **`environment`** (`E`) | Secrets management, API key masking, network/file sandbox guardrails, and enterprise environment isolation. |

### #3 `LOOA` vs. `NOOA` (`OO Agents` / `OOP Agents`)

Python OOP frameworks such as **`NOOA`** (`NVIDIA-labs OO Agents`, `arXiv:2607.20709`) model an agent inside Python alone. **`LOOA` (`Liate Object-Oriented Agents`)** provides full cross-language **Object-Oriented Platform** across **`Python`**, **`TypeScript`**, and **`agent.json`** with explicit 5-layer `L·I·A·T·E` modularity (`llm`, `integration`, `agent`, `tools`, `environment`), `Bring Your Own Framework` (`CrewAI`, `PydanticAI`, `LangGraph`, `AutoGen`, `Mastra`), `MCP v2`, `SandboxGuard`, `DurableRunStore`, A2A v1.0, and `:7071` HTTP/SSE serving.

---

## [3] Real Production Ecosystem Traction

| Registry | Package Distribution | Total Downloads | Telemetry Source |
| :--- | :--- | :--- | :--- |
| **PyPI** | [`openliate`](https://pypi.org/project/openliate/) | **945+** | [pypistats.org/packages/openliate](https://pypistats.org/packages/openliate) (3,401+ with mirrors) |
| **PyPI** | [`liate`](https://pypi.org/project/liate/) | **729+** | [pypistats.org/packages/liate](https://pypistats.org/packages/liate) (2,500+ with mirrors) |
| **npm** | [`openliate`](https://www.npmjs.com/package/openliate) | **1,148+** | Direct Developer CLI & Runners |
| **npm** | [`@openliate/liate`](https://www.npmjs.com/package/@openliate/liate) | **1,047+** | TypeScript SDK Imports |
| **Total** | **Combined Ecosystem** | **8,096+ Total Installs** | **Over 3,869+ Direct Human Installs (`without_mirrors`)** |

---

## [4] Links & Ecosystem

* **Website & Documentation:** [https://liate.dev](https://liate.dev) · [https://docs.liate.dev](https://docs.liate.dev)
* **GitHub Repository:** [https://github.com/escvinod/liate](https://github.com/escvinod/liate)
* **Developer Community:** [escvinod Community](https://github.com/escvinod/liate/discussions)

---

## [5] License

[MIT License](https://github.com/escvinod/liate/blob/main/LICENSE) © 2026 escvinod.

<br>

<div align="center">

**Liate (`liate.cpp`) — Runtime for Object-Oriented Agents · Build Once, Run Anywhere · A Class is an Agent**

<br>

*Any AI Agent is a Class [OOP] · Bring Any Framework, Any Cloud — Built for Developers. By Developers.*

</div>
