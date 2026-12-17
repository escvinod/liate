import { liate } from "../../../sdk/liate-ts/src/liate";

const DEFAULT_CLOUD_MCP_URL = "https://code.coffeeql.dev/api/mcp";
const DEFAULT_STUDIO_URL = "http://127.0.0.1:3080";

function getCoffeeqlConfig() {
  const apiKey = (process.env.COFFEEQL_API_KEY || "").trim();
  const studioUrl = (process.env.COFFEEQL_STUDIO_URL || DEFAULT_STUDIO_URL).replace(/\/$/, "");
  return { apiKey, studioUrl };
}

async function callCoffeeqlApi(
  path: string,
  init?: { method?: "GET" | "POST"; body?: Record<string, unknown> }
): Promise<string> {
  const { apiKey, studioUrl } = getCoffeeqlConfig();
  if (!apiKey) {
    throw new Error("Missing COFFEEQL_API_KEY in environment (.env or .env.local).");
  }

  const method = init?.method || "GET";
  const res = await fetch(`${studioUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`CoffeeQL ${method} ${path} failed (${res.status}): ${text}`);
  }
  return text;
}

function buildCoffeeqlTools() {
  const { apiKey } = getCoffeeqlConfig();
  if (apiKey.startsWith("cql_sk_")) {
    return {
      coffeeql: {
        url: process.env.COFFEEQL_MCP_URL || DEFAULT_CLOUD_MCP_URL,
        headers: {
          Authorization: "Bearer $COFFEEQL_API_KEY",
        },
        tools: ["*"],
      },
    };
  }

  return [
    {
      type: "mcp-inline" as const,
      name: "coffeeql",
      version: "0.1.0",
      tools: [
        {
          name: "coffeeql_list_databases",
          description: "List all databases currently connected in CoffeeQL Studio and cache telemetry.",
          parameters: { type: "object", properties: {} },
          execute: async () => callCoffeeqlApi("/v1/databases"),
        },
        {
          name: "coffeeql_get_catalog",
          description: "Fetch the auto-discovered CoffeeQL schema catalog (databases, tables, columns, keys, indexes).",
          parameters: { type: "object", properties: {} },
          execute: async () => callCoffeeqlApi("/v1/catalog"),
        },
        {
          name: "coffeeql_query",
          description:
            "Execute a CoffeeQL CQL query against connected databases, e.g. users[].give(id, name).cup(10) or table[].count().",
          parameters: {
            type: "object",
            properties: {
              cql: {
                type: "string",
                description: "CoffeeQL query string (for example: liate_pgvector_demo[].cup(5))",
              },
              paramsJson: {
                type: "string",
                description: "Optional JSON string of query parameters (object or array)",
              },
              dryRun: {
                type: "boolean",
                description: "Set true to validate/dry-run without committing writes",
              },
            },
            required: ["cql"],
          },
          execute: async (args: Record<string, unknown>) => {
            const payload: Record<string, unknown> = { cql: String(args.cql || "") };
            if (typeof args.paramsJson === "string" && args.paramsJson.trim()) {
              payload.params = JSON.parse(args.paramsJson);
            }
            if (typeof args.dryRun === "boolean") {
              payload.dry_run = args.dryRun;
            }
            return callCoffeeqlApi("/v1/query", { method: "POST", body: payload });
          },
        },
        {
          name: "coffeeql_history",
          description: "List journaled write commits recorded by CoffeeQL for audit and undo.",
          parameters: { type: "object", properties: {} },
          execute: async () => callCoffeeqlApi("/history"),
        },
      ],
    },
  ];
}

/**
 * CoffeeQLAgent — OpenLiate Database Operations Agent connected to CoffeeQL.
 * Supports Cloud HTTP MCP (cql_sk_*) and local CoffeeQL Studio MCP v2 bridge (cql_tok_*).
 */
export class CoffeeQLAgent extends liate {
  public llm = "sarvam/sarvam-105b";

  public integration = {
    memory: "sessions/coffeeql-agent",
  };

  public agent = {
    name: "coffeeql-agent",
    version: "0.1.0",
    intent:
      "Autonomous Database Operations Agent powered by CoffeeQL and OpenLiate. Always inspect connected databases and the schema catalog before querying with CoffeeQL CQL syntax (such as table[].cup(10) or table[].give(col1, col2).cup(10)), and cite exact returned rows and metrics.",
    maxSteps: 8,
  };

  public tools = buildCoffeeqlTools();

  public environment = {
    SARVAM_API_KEY: "$SARVAM_API_KEY",
    COFFEEQL_API_KEY: "$COFFEEQL_API_KEY",
    COFFEEQL_STUDIO_URL: "$COFFEEQL_STUDIO_URL",
  };
}

export default CoffeeQLAgent;
