import sys
import os
import json

# Auto-load local .env if present
if os.path.exists(".env"):
    with open(".env") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))

# Add sdk/liate-py/src to sys.path so it works directly
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../src")))

from liate import liate

class StarterAgent(liate):
    # Large Models: Native Routing across Indic & 65+ Multi-Provider AI Models:
    # - "sarvam/sarvam-105b" (Sarvam AI Indic Foundation Model - Startup Program 2026)
    # - "sarvam/sarvam-prism" (Sarvam AI System-1 Decision & LoRA Model ~44ms)
    # - "sarvam/sarvam-30b" | "sarvam/bulbul-v4" | "sarvam/saaras-v4"
    # - "gnani/prisma-v3" (Gnani AI STT 10+ Indic Languages) | "gnani/timbre-v3" (Gnani AI TTS Multilingual)
    # - "neon/gemini-2.5-pro" | "neon/gemini-2.5-flash" (Google Gemini Series)
    # - "neon/claude-3-7-sonnet" | "neon/claude-3-5-haiku" (Anthropic Series)
    # - 65+ AI Models via Neon AI Gateway with JEV System-One Heuristic Routing
    llm = "sarvam/sarvam-105b"

    # Integration: Co-located Persistent Memory & Knowledge Context
    integration = {"memory": "sessions/agentyaan"}

    # Agent Harness: Autonomous ReAct Loop Layer (OOP Encapsulated)
    agent = {
        "name": "agentyaan",
        "version": "0.5.0",
        "intent": "OOP AI Agent · Built on Liate · Selected for India's Sarvam AI Startup Program 2026",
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
        # 100+ tools: dispatch phone calls, manage Truecaller verified agents, call batching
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
        "SARVAM_API_KEY": os.environ.get("SARVAM_API_KEY", "$SARVAM_API_KEY"),
        "BOLNA_API_KEY": os.environ.get("BOLNA_API_KEY", "$BOLNA_API_KEY"),
        "GNANI_API_KEY": os.environ.get("GNANI_API_KEY", "$GNANI_API_KEY"),
        "NEON_API_KEY": os.environ.get("NEON_API_KEY", "$NEON_API_KEY")
    }

def main():
    agent = StarterAgent()
    print("=== [agent.py] Agent Unified Module (AUM) ===")
    print(json.dumps(agent.to_module(), indent=2))

    print("\n=== [agent.py] Executing Agent 'agentyaan' via OM Runtime ===")
    try:
        result = agent.run("Introduce Mission AgentYaan and explain how modular OOP AI agents work in Liate.")
        print("\nAgent Output:\n" + result.text)
    except ConnectionError as e:
        print("\nNote: Liate API daemon connection notice:")
        print(str(e))
    except Exception as e:
        print("\nExecution result / note:", str(e))

if __name__ == "__main__":
    main()
