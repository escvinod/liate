// src/core/schema.ts
// Web-Standard AUM JSON Schema (Draft 2020-12) & OpenAPI 3.1.0 Generator.
// Zero Node-only imports so Node, Bun, Deno, and Fastly/Cloudflare WASM runtimes share the same contract.

import { z } from "zod";
import { AUMSchema } from "@/core/aum-schema";
import { LIATE_SPEC_VERSION, PACKAGE_NAME, PROTOCOL_VERSIONS, VERSION } from "@/core/version";

export const AUM_SCHEMA_ID = "https://liate.dev/schemas/agent.schema.json";

export interface OpenApiOptions {
  serverUrl?: string;
  runtimeMode?: "full" | "edge-wasm";
  title?: string;
}

/**
 * Generates an author-friendly JSON Schema Draft 2020-12 from live `AUMSchema`,
 * supporting all 3 Liate layer styles (`llm · integration · agent · tools · environment`,
 * shorthand `L · I · A · T · E`, and TitleCase aliases).
 */
export function generateAumJsonSchema(): Record<string, any> {
  const base = (z as any).toJSONSchema(AUMSchema) as Record<string, any>;
  const props = { ...(base.properties || {}) };

  const llmDesc = "Layer [llm / L]: Large Model routing ('<provider>/<model>', config object, or MultiModelMap).";
  const intDesc = "Layer [integration / I]: Session memory, vector RAG knowledge, context, and state.";
  const agentDesc = "Layer [agent / A]: Identity, intent, external framework adapter (framework), Workflow, DAG, cyclic Graph, Plan, Schedule, skills, and subAgents.";
  const toolsDesc = "Layer [tools / T]: MCP servers (stdio/HTTP), builtin tools, REST API tools, or function tools.";
  const envDesc = "Layer [environment / E]: Environment variable bindings ($VAR), logs, and sandbox configuration.";

  const withDesc = (schemaObj: any, description: string) => ({
    ...(schemaObj && typeof schemaObj === "object" ? schemaObj : {}),
    description
  });

  const schemaL = withDesc(props.L, llmDesc);
  const schemaI = withDesc(props.I, intDesc);
  const schemaA = withDesc(props.A, agentDesc);
  const schemaT = withDesc(props.T, toolsDesc);
  const schemaE = withDesc(props.E, envDesc);

  return {
    $schema: base.$schema || "https://json-schema.org/draft/2020-12/schema",
    $id: AUM_SCHEMA_ID,
    title: "OpenLiate Agent Unified Module (AUM)",
    description: `Declarative 5-layer agent specification (L·I·A·T·E spec v${LIATE_SPEC_VERSION}, runtime v${VERSION}).`,
    type: "object",
    properties: {
      $schema: { type: "string", description: "Optional JSON Schema reference for editor validation." },
      specVersion: { type: "string", description: `Liate AUM specification version (current: '${LIATE_SPEC_VERSION}').` },
      llm: schemaL,
      integration: schemaI,
      agent: schemaA,
      tools: schemaT,
      environment: schemaE,
      L: schemaL,
      I: schemaI,
      A: schemaA,
      T: schemaT,
      E: schemaE,
      LLM: schemaL,
      Integration: schemaI,
      Agent: schemaA,
      Tools: schemaT,
      Environment: schemaE
    },
    anyOf: [
      { required: ["llm", "agent"] },
      { required: ["L", "A"] },
      { required: ["LLM", "Agent"] }
    ],
    additionalProperties: true
  };
}

function jsonResponse(description: string, schemaRefOrObj: Record<string, any>) {
  return {
    description,
    content: {
      "application/json": {
        schema: schemaRefOrObj
      }
    }
  };
}

function refSchema(name: string) {
  return { $ref: `#/components/schemas/${name}` };
}

/**
 * Generates an OpenAPI 3.1.0 specification covering the Liate Hono HTTP API or Edge WASM runtime.
 */
export function generateOpenApiSpec(options: OpenApiOptions = {}): Record<string, any> {
  const mode = options.runtimeMode || "full";
  const serverUrl = (options.serverUrl || "http://localhost:7071").replace(/\/+$/, "");
  const title = options.title || (mode === "edge-wasm" ? "OpenLiate Edge WASM API" : "OpenLiate Agent API");

  const aumComponent = { ...generateAumJsonSchema() };
  delete aumComponent.$schema;
  delete aumComponent.$id;

  const paths: Record<string, any> = {
    "/health": {
      get: {
        tags: ["Discovery"],
        summary: "Runtime health and version metadata",
        responses: {
          "200": jsonResponse("Runtime status, Liate version, host runtime, and protocol versions.", refSchema("HealthResponse"))
        }
      }
    },
    "/schema": {
      get: {
        tags: ["Discovery"],
        summary: "AUM JSON Schema (Draft 2020-12) for agent modules",
        responses: {
          "200": jsonResponse("JSON Schema validating canonical lowercase, shorthand L·I·A·T·E, and TitleCase agent modules.", { type: "object" })
        }
      }
    },
    "/openapi.json": {
      get: {
        tags: ["Discovery"],
        summary: "OpenAPI 3.1.0 specification document",
        responses: {
          "200": jsonResponse("OpenAPI 3.1.0 JSON document.", { type: "object" })
        }
      }
    },
    "/models": {
      get: {
        tags: ["Discovery"],
        summary: "Discover live models from configured LLM providers",
        parameters: [
          { name: "provider", in: "query", required: false, schema: { type: "string" }, description: "Optional provider filter (e.g. sarvam, groq, ollama, openrouter)." }
        ],
        responses: {
          "200": jsonResponse("OpenAI-compatible model list.", { type: "object" })
        }
      }
    },
    "/.well-known/agent-card.json": {
      get: {
        tags: ["A2A"],
        summary: `A2A v${PROTOCOL_VERSIONS.a2a} Agent Card discovery`,
        responses: {
          "200": jsonResponse("A2A v1.0 compliant AgentCard.", { type: "object" })
        }
      }
    },
    "/run": {
      post: {
        tags: ["Execution"],
        summary: "Execute an agent turn, workflow, DAG, cyclic graph, or plan",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: refSchema("RunRequest")
            }
          }
        },
        responses: {
          "200": jsonResponse("Execution result with output text, reasoning steps, and model info.", refSchema("RunResponse")),
          "400": jsonResponse("Invalid request payload.", refSchema("ErrorResponse")),
          "500": jsonResponse("Execution error.", refSchema("ErrorResponse"))
        }
      }
    },
    "/stream": {
      post: {
        tags: ["Execution"],
        summary: "Execute an agent and stream Server-Sent Events (tokens, steps, done)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: refSchema("RunRequest")
            }
          }
        },
        responses: {
          "200": {
            description: "SSE event stream (start, token, step, message, done, error).",
            content: {
              "text/event-stream": {
                schema: { type: "string" }
              }
            }
          },
          "400": jsonResponse("Invalid JSON or missing input.", refSchema("ErrorResponse"))
        }
      }
    }
  };

  if (mode === "full") {
    paths["/chat"] = {
      post: {
        tags: ["Execution"],
        summary: "Stateful multi-turn chat turn bound to sessionId",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  message: { type: "string" },
                  input: { type: "string" },
                  sessionId: { type: "string" },
                  spec: refSchema("AgentModule"),
                  module: refSchema("AgentModule"),
                  path: { type: "string" },
                  keys: { type: "object", additionalProperties: { type: "string" } },
                  options: { type: "object" }
                }
              }
            }
          }
        },
        responses: {
          "200": jsonResponse("Chat reply.", { type: "object" }),
          "400": jsonResponse("Missing message.", refSchema("ErrorResponse"))
        }
      }
    };

    paths["/plan"] = {
      post: {
        tags: ["Orchestration"],
        summary: "Generate an inspectable execution Plan without running steps",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  input: { type: "string" },
                  goal: { type: "string" },
                  spec: refSchema("AgentModule"),
                  module: refSchema("AgentModule"),
                  path: { type: "string" },
                  keys: { type: "object", additionalProperties: { type: "string" } },
                  options: { type: "object" }
                }
              }
            }
          }
        },
        responses: {
          "200": jsonResponse("Generated Plan specification.", { type: "object" }),
          "400": jsonResponse("Missing input.", refSchema("ErrorResponse"))
        }
      }
    };

    for (const kind of ["workflow", "dag", "graph"] as const) {
      paths[`/${kind}/resume`] = {
        post: {
          tags: ["Orchestration"],
          summary: `Resume a durable SQLite ${kind} execution by runId`,
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["runId"],
                  properties: {
                    runId: { type: "string" },
                    spec: refSchema("AgentModule"),
                    path: { type: "string" },
                    keys: { type: "object", additionalProperties: { type: "string" } },
                    options: { type: "object" }
                  }
                }
              }
            }
          },
          responses: {
            "200": jsonResponse("Resumed execution result.", refSchema("RunResponse")),
            "400": jsonResponse("Missing runId.", refSchema("ErrorResponse"))
          }
        }
      };
    }

    paths["/resume"] = {
      post: {
        tags: ["HITL & Observability"],
        summary: "Approve, edit, or reject a paused HITL checkpoint",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["checkpointId", "approved"],
                properties: {
                  checkpointId: { type: "string" },
                  approved: { type: "boolean" },
                  reason: { type: "string" },
                  updatedArgs: { type: "object" },
                  spec: refSchema("AgentModule"),
                  path: { type: "string" },
                  keys: { type: "object", additionalProperties: { type: "string" } },
                  options: { type: "object" }
                }
              }
            }
          }
        },
        responses: {
          "200": jsonResponse("Resumed execution result.", refSchema("RunResponse")),
          "400": jsonResponse("Invalid checkpoint payload.", refSchema("ErrorResponse"))
        }
      }
    };

    paths["/checkpoints"] = {
      get: {
        tags: ["HITL & Observability"],
        summary: "List persisted HITL checkpoints",
        parameters: [
          { name: "status", in: "query", schema: { type: "string", enum: ["paused", "completed", "rejected", "all"] } },
          { name: "agent", in: "query", schema: { type: "string" } }
        ],
        responses: { "200": jsonResponse("Checkpoint list.", { type: "object" }) }
      }
    };

    paths["/logs"] = {
      get: {
        tags: ["HITL & Observability"],
        summary: "Query redacted Layer [E] structured JSONL agent logs",
        parameters: [
          { name: "agent", in: "query", schema: { type: "string" } },
          { name: "runId", in: "query", schema: { type: "string" } },
          { name: "level", in: "query", schema: { type: "string", enum: ["debug", "info", "warn", "error"] } },
          { name: "minLevel", in: "query", schema: { type: "string", enum: ["debug", "info", "warn", "error"] } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1 } }
        ],
        responses: { "200": jsonResponse("Filtered agent log entries.", { type: "object" }) }
      }
    };

    paths["/evals/run"] = {
      post: {
        tags: ["HITL & Observability"],
        summary: "Execute declarative agent evaluation assertions",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["cases"],
                properties: {
                  suiteName: { type: "string" },
                  cases: { type: "array", items: { type: "object" } },
                  concurrency: { type: "integer", minimum: 1 },
                  minPassRate: { type: "number", minimum: 0, maximum: 1 },
                  spec: refSchema("AgentModule"),
                  module: refSchema("AgentModule"),
                  path: { type: "string" },
                  keys: { type: "object", additionalProperties: { type: "string" } },
                  options: { type: "object" }
                }
              }
            }
          }
        },
        responses: { "200": jsonResponse("Evaluation report and Markdown summary.", { type: "object" }) }
      }
    };

    paths["/hub"] = {
      get: {
        tags: ["Discovery"],
        summary: "List bundled local Hub agent templates",
        responses: { "200": jsonResponse("Hub agent list.", { type: "object" }) }
      }
    };

    paths["/cron"] = {
      get: {
        tags: ["Orchestration"],
        summary: "List registered scheduled agent jobs",
        responses: { "200": jsonResponse("Cron job summary.", { type: "object" }) }
      }
    };

    paths["/skills"] = {
      get: {
        tags: ["Skills"],
        summary: "List cached skills.sh skills",
        responses: { "200": jsonResponse("Cached skill list.", { type: "object" }) }
      }
    };

    paths["/a2a"] = {
      post: {
        tags: ["A2A"],
        summary: `A2A v${PROTOCOL_VERSIONS.a2a} JSON-RPC 2.0 endpoint (message/send, message/stream, tasks/get, tasks/cancel)`,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["jsonrpc", "method"],
                properties: {
                  jsonrpc: { type: "string", enum: ["2.0"] },
                  id: { oneOf: [{ type: "string" }, { type: "number" }, { type: "null" }] },
                  method: { type: "string" },
                  params: { type: "object" }
                }
              }
            }
          }
        },
        responses: { "200": jsonResponse("JSON-RPC 2.0 response.", { type: "object" }) }
      }
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title,
      version: VERSION,
      description: `OpenAPI specification for ${PACKAGE_NAME} (LIATE Spec v${LIATE_SPEC_VERSION}, A2A v${PROTOCOL_VERSIONS.a2a}).`,
      license: {
        name: "MIT",
        url: "https://opensource.org/licenses/MIT"
      }
    },
    servers: [{ url: serverUrl }],
    paths,
    components: {
      schemas: {
        AgentModule: aumComponent,
        RunRequest: {
          type: "object",
          properties: {
            input: { type: "string", description: "User prompt or task instruction." },
            prompt: { type: "string", description: "Alias for input." },
            spec: refSchema("AgentModule"),
            module: refSchema("AgentModule"),
            path: { type: "string", description: "Server-mode liate.json / agent.json / agent.ts path." },
            keys: { type: "object", additionalProperties: { type: "string" }, description: "Per-request API key overrides." },
            options: { type: "object", description: "Execution overrides (model, modelTag, maxSteps, stream, runId)." }
          }
        },
        RunResponse: {
          type: "object",
          properties: {
            success: { type: "boolean" },
            output: { type: "string" },
            thought: { type: "string" },
            steps: { type: "array", items: { type: "object" } },
            totalSteps: { type: "integer" },
            model: { type: "string" },
            finishReason: { type: "string" },
            checkpointId: { type: "string" },
            runId: { type: "string" },
            durationMs: { type: "number" }
          }
        },
        HealthResponse: {
          type: "object",
          properties: {
            status: { type: "string" },
            framework: { type: "string" },
            version: { type: "string" },
            specVersion: { type: "string" },
            runtime: { type: "string" },
            runtimeVersion: { type: ["string", "null"] },
            protocols: { type: "object", additionalProperties: { type: "string" } },
            timestamp: { type: "string" }
          }
        },
        ErrorResponse: {
          type: "object",
          properties: {
            success: { type: "boolean" },
            error: { type: "string" },
            durationMs: { type: "number" }
          }
        }
      }
    }
  };
}
