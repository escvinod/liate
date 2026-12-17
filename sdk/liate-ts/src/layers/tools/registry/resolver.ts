import fs from "fs";
import path from "path";
import { resolveLiateFile, writeJsonAtomicSync } from "@/core/fs";
import type { AgentTool } from "@/layers/agent/types";
import type { McpServerConfig, ParsedToolSpec } from "@/layers/tools/types";
import { MCP } from "@/layers/tools/mcp/client";
import { createInlineMcpTools } from "@/layers/tools/mcp/inline";
import { resolveBuiltinTool } from "@/layers/tools/builtin/registry";
import { createApiTool } from "@/layers/tools/api/builder";
import { resolveApiToolPreset } from "@/layers/tools/api/registry";

const BUILTIN_HTTP_MCP_PRESETS: Record<string, McpServerConfig> = {
  agentmail: {
    id: "agentmail",
    name: "agentmail",
    description: "AgentMail remote HTTP MCP server",
    transport: "http",
    url: "https://mcp.agentmail.to/mcp",
    headers: {
      Authorization: "Bearer $AGENTMAIL_API_KEY"
    }
  }
};

/**
 * Layer [T] Tool & MCP Registry
 */
export class ToolRegistry {
  public static parseSpec(spec: string): ParsedToolSpec {
    const trimmed = spec.trim();

    if (trimmed.toLowerCase() === "fetch" || trimmed.toLowerCase() === "mcp:fetch" || trimmed.toLowerCase() === "mcp/fetch") {
      return {
        raw: trimmed,
        isMcp: true,
        serverName: "fetch"
      };
    }

    if (trimmed.startsWith("mcp:")) {
      const remainder = trimmed.slice(4);
      const colonIndex = remainder.indexOf(":");

      if (colonIndex === -1) {
        return {
          raw: trimmed,
          isMcp: true,
          isBuiltin: false,
          serverName: remainder.trim(),
          selectedTools: undefined
        };
      }

      const serverName = remainder.slice(0, colonIndex).trim();
      const toolsPart = remainder.slice(colonIndex + 1).trim();
      const selectedTools = toolsPart ? toolsPart.split(",").map((s) => s.trim()).filter(Boolean) : undefined;

      return {
        raw: trimmed,
        isMcp: true,
        isBuiltin: false,
        serverName,
        selectedTools
      };
    }

    if (trimmed.includes(":")) {
      const [serverName, toolsPart] = trimmed.split(":");
      const selectedTools = toolsPart ? toolsPart.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
      return {
        raw: trimmed,
        isMcp: true,
        isBuiltin: false,
        serverName: serverName.trim(),
        selectedTools
      };
    }

    return {
      raw: trimmed,
      isMcp: true,
      isBuiltin: false,
      serverName: trimmed,
      selectedTools: undefined
    };
  }

  public static getMcpJsonPath(): string {
    const candidates = [
      resolveLiateFile("mcp.json"),
      path.resolve(process.cwd(), "..", ".liate", "mcp.json")
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
    return resolveLiateFile("mcp.json");
  }

  public static readWorkspaceMcpServers(): Record<string, any> {
    const mcpJsonPath = ToolRegistry.getMcpJsonPath();
    if (fs.existsSync(mcpJsonPath)) {
      const raw = fs.readFileSync(mcpJsonPath, "utf-8");
      const parsed = JSON.parse(raw);
      return parsed.mcpServers || parsed || {};
    }
    return {};
  }

  public static cacheMcpServer(serverName: string, config: McpServerConfig): void {
    const mcpJsonPath = ToolRegistry.getMcpJsonPath();
    const existing = fs.existsSync(mcpJsonPath) ? ToolRegistry.readWorkspaceMcpServers() : {};
    const data: { mcpServers: Record<string, any> } = { mcpServers: { ...existing } };

    data.mcpServers[serverName] = {
      name: config.name || serverName,
      transport: config.transport || (config.url ? "http" : "stdio"),
      ...(config.command ? { command: config.command } : {}),
      ...(config.args ? { args: config.args } : {}),
      ...(config.url ? { url: config.url } : {}),
      ...(config.headers ? { headers: config.headers } : {}),
      ...(config.env ? { env: config.env } : {})
    };

    writeJsonAtomicSync(mcpJsonPath, data, true);
  }

  public static loadMcpConfig(serverName: string, customEnv: Record<string, string | undefined> = process.env): McpServerConfig {
    let parsed: McpServerConfig | null = null;

    const workspaceServers = ToolRegistry.readWorkspaceMcpServers();
    if (workspaceServers && workspaceServers[serverName]) {
      const s = workspaceServers[serverName];
      parsed = {
        id: serverName,
        name: s.name || serverName,
        description: s.description,
        transport: s.transport || (s.url ? "http" : "stdio"),
        command: s.command,
        args: s.args,
        url: s.url,
        headers: s.headers,
        env: s.env
      };
    }

    if (!parsed) {
      const preset = BUILTIN_HTTP_MCP_PRESETS[serverName.trim().toLowerCase()];
      if (preset) {
        parsed = {
          ...preset,
          headers: preset.headers ? { ...preset.headers } : undefined
        };
      }
    }

    if (!parsed) {
      throw new Error(`MCP server '${serverName}' not found. Define it directly inline in Layer [T] (e.g. { url: "...", transport: "http" }) or register it in .liate/mcp.json.`);
    }

    const resolvedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.headers || {})) {
      if (typeof v === "string" && v.startsWith("$")) {
        const envName = v.slice(1);
        resolvedHeaders[k] = customEnv[envName] || "";
      } else if (typeof v === "string" && v.includes("$")) {
        resolvedHeaders[k] = v.replace(/\$([A-Z0-9_]+)/g, (_, name) => customEnv[name] || "");
      } else {
        resolvedHeaders[k] = String(v);
      }
    }

    let resolvedUrl = parsed.url;
    if (resolvedUrl && resolvedUrl.includes("$")) {
      resolvedUrl = resolvedUrl.replace(/\$([A-Z0-9_]+)/g, (_, name) => customEnv[name] || "");
    }

    return {
      ...parsed,
      url: resolvedUrl,
      headers: resolvedHeaders
    };
  }

  public static async resolveTools(
    specs: Array<string | AgentTool | Record<string, any>> | Record<string, any>,
    customEnv: Record<string, string | undefined> = process.env
  ): Promise<AgentTool[]> {
    const resolved: AgentTool[] = [];
    let rawList: Array<string | AgentTool | Record<string, any>> = [];

    if (Array.isArray(specs)) {
      rawList = specs;
    } else if (typeof specs === "object" && specs !== null) {
      if ("command" in specs || "url" in specs) {
        rawList = [{ id: "inline_tool", name: "inline_tool", ...specs }];
      } else {
        rawList = [];
        for (const [key, val] of Object.entries(specs)) {
          if (key.toLowerCase() === "builtin" && Array.isArray(val)) {
            for (const b of val) {
              const bStr = String(b || "").trim();
              if (bStr) {
                rawList.push(bStr.toLowerCase().startsWith("builtin:") ? bStr : `builtin:${bStr}`);
              }
            }
          } else if (typeof val === "object" && val !== null) {
            rawList.push({ id: key, name: key, ...val });
          } else {
            rawList.push(key);
          }
        }
      }
    }

    for (const item of rawList) {
      if (typeof item === "object" && item !== null) {
        if ("name" in item && "execute" in item && typeof (item as any).execute === "function") {
          resolved.push(item as AgentTool);
          continue;
        }

        if ((item as any).type === "mcp-inline" && Array.isArray((item as any).tools)) {
          const { tools } = createInlineMcpTools(item as any);
          resolved.push(...tools);
          continue;
        }

        if ((item as any).type === "api" && (item as any).url && (item as any).name) {
          resolved.push(createApiTool(item as any, customEnv));
          continue;
        }

        if ("command" in item || "url" in item) {
          const rawArgs = (item as any).args;
          const resolvedArgs = Array.isArray(rawArgs)
            ? rawArgs.map((arg) => typeof arg === "string" ? arg.replace(/\$([A-Z0-9_]+)/g, (_, name) => customEnv[name] || process.env[name] || "") : arg)
            : undefined;

          const rawEnv = (item as any).env;
          const resolvedEnv: Record<string, string> = {};
          if (rawEnv && typeof rawEnv === "object") {
            for (const [k, v] of Object.entries(rawEnv)) {
              resolvedEnv[k] = typeof v === "string"
                ? v.replace(/\$([A-Z0-9_]+)/g, (_, name) => customEnv[name] || process.env[name] || "")
                : String(v);
            }
          }

          let resolvedUrl = (item as any).url;
          if (resolvedUrl && typeof resolvedUrl === "string" && resolvedUrl.includes("$")) {
            resolvedUrl = resolvedUrl.replace(/\$([A-Z0-9_]+)/g, (_, name) => customEnv[name] || process.env[name] || "");
          }

          const rawHeaders = (item as any).headers;
          const resolvedHeaders: Record<string, string> = {};
          if (rawHeaders && typeof rawHeaders === "object") {
            for (const [k, v] of Object.entries(rawHeaders)) {
              resolvedHeaders[k] = typeof v === "string"
                ? v.replace(/\$([A-Z0-9_]+)/g, (_, name) => customEnv[name] || process.env[name] || "")
                : String(v);
            }
          }

          const inlineConfig: McpServerConfig = {
            id: (item as any).id || (item as any).name || "inline_mcp",
            name: (item as any).name || (item as any).id || "inline_mcp",
            transport: (item as any).transport || ((item as any).url ? "http" : "stdio"),
            command: (item as any).command,
            args: resolvedArgs,
            url: resolvedUrl,
            env: Object.keys(resolvedEnv).length > 0 ? resolvedEnv : undefined,
            headers: Object.keys(resolvedHeaders).length > 0 ? resolvedHeaders : undefined
          };

          const rawFilter = (item as any).tools || (item as any).selectedTools;
          const toolFilter: string[] | undefined = Array.isArray(rawFilter)
            ? (rawFilter.includes("*") ? undefined : rawFilter)
            : typeof rawFilter === "string" && rawFilter !== "*"
            ? rawFilter.split(",").map((s: string) => s.trim()).filter(Boolean)
            : undefined;

          const tools = await MCP.discoverTools(inlineConfig, toolFilter);
          resolved.push(...tools);
          continue;
        }
      }

      if (typeof item === "string") {
        const trimmed = item.trim();

        // Built-in local tools: "builtin:datetime", "builtin:math", "builtin:*"
        if (trimmed.toLowerCase().startsWith("builtin:")) {
          resolved.push(...resolveBuiltinTool(trimmed));
          continue;
        }

        // Preset API tools: "api:<name>"
        if (trimmed.toLowerCase().startsWith("api:")) {
          const preset = resolveApiToolPreset(trimmed);
          if (!preset) {
            throw new Error(
              `[Liate Tool Error]: API preset '${trimmed}' is not registered in API_TOOL_PRESETS. Register it with registerApiToolPreset() or declare an inline { type: "api", name, url } object.`
            );
          }
          resolved.push(createApiTool(preset, customEnv));
          continue;
        }

        const parsed = this.parseSpec(trimmed);

        if (trimmed.toLowerCase() === "fetch" || trimmed.toLowerCase() === "mcp:fetch" || trimmed.toLowerCase() === "mcp/fetch") {
          const tools = await MCP.discoverTools({
            id: "fetch",
            name: "fetch",
            transport: "stdio",
            command: "uvx",
            args: ["mcp-server-fetch"]
          }, parsed.selectedTools);
          resolved.push(...tools);
          continue;
        }

        if (parsed.isMcp && parsed.serverName) {
          const config = this.loadMcpConfig(parsed.serverName, customEnv);
          const tools = await MCP.discoverTools(config, parsed.selectedTools);
          resolved.push(...tools);
        }
      }
    }

    return resolved;
  }
}
