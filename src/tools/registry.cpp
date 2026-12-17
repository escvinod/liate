#include "liate/tools.hpp"

#include <algorithm>
#include <cctype>
#include <fstream>
#include <sstream>

namespace liate {

namespace fs = std::filesystem;

namespace {

std::string to_lower_copy(std::string_view s) {
  std::string out(s);
  std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return out;
}

std::string trim_copy(std::string_view s) {
  size_t a = 0;
  while (a < s.size() && std::isspace(static_cast<unsigned char>(s[a]))) ++a;
  size_t b = s.size();
  while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) --b;
  return std::string(s.substr(a, b - a));
}

std::string expand_dollar_env(std::string_view input, const std::map<std::string, std::string>& env) {
  std::string out(input);
  size_t pos = 0;
  while ((pos = out.find('$', pos)) != std::string::npos) {
    size_t start = pos + 1;
    size_t end = start;
    while (end < out.size() && (std::isalnum(static_cast<unsigned char>(out[end])) || out[end] == '_')) {
      ++end;
    }
    if (end == start) {
      ++pos;
      continue;
    }
    std::string var_name = out.substr(start, end - start);
    auto it = env.find(var_name);
    if (it != env.end()) {
      out.replace(pos, 1 + var_name.size(), it->second);
      pos += it->second.size();
    } else {
      pos = end;
    }
  }
  return out;
}

std::optional<McpServerConfig> builtin_http_mcp_preset(std::string_view name) {
  std::string lower = to_lower_copy(trim_copy(name));
  if (lower == "agentmail") {
    return McpServerConfig{
        .id = "agentmail",
        .name = "agentmail",
        .description = "AgentMail remote HTTP MCP server",
        .transport = "http",
        .url = "https://mcp.agentmail.to/mcp",
        .headers = {{"Authorization", "Bearer $AGENTMAIL_API_KEY"}},
    };
  }
  return std::nullopt;
}

}  // namespace

void ToolRegistry::register_tool(ToolDefinition tool) {
  for (auto& existing : tools_) {
    if (existing.name == tool.name) {
      existing = std::move(tool);
      return;
    }
  }
  tools_.push_back(std::move(tool));
}

bool ToolRegistry::has_tool(std::string_view name) const {
  return find(name).has_value();
}

std::optional<ToolDefinition> ToolRegistry::find(std::string_view name) const {
  for (const auto& t : tools_) {
    if (t.name == name) return t;
  }
  return std::nullopt;
}

std::expected<std::string, ToolError> ToolRegistry::execute(std::string_view name,
                                                            const Json& args,
                                                            const ToolContext& ctx) const {
  auto tool = find(name);
  if (!tool) {
    return std::unexpected(ToolError{"Unknown tool: '" + std::string(name) + "'"});
  }
  if (!tool->execute) {
    return std::unexpected(ToolError{"Tool '" + std::string(name) + "' has no executable handler"});
  }
  return tool->execute(args, ctx);
}

Json ToolRegistry::to_openai_tools() const {
  Json arr = Json::array();
  for (const auto& t : tools_) {
    arr.push_back(t.to_openai_tool());
  }
  return arr;
}

void ToolRegistry::close_all() {
  for (auto& client : mcp_clients_) {
    if (client) client->close();
  }
  mcp_clients_.clear();
}

std::map<std::string, McpServerConfig> ToolRegistry::read_workspace_mcp_servers(const fs::path& base_dir) {
  std::map<std::string, McpServerConfig> out;
  std::error_code ec;
  fs::path p1 = LiateFs::workspace_liate_root(base_dir) / "mcp.json";
  fs::path p2 = base_dir.has_parent_path() ? LiateFs::workspace_liate_root(base_dir.parent_path()) / "mcp.json" : fs::path();
  fs::path chosen = fs::exists(p1, ec) ? p1 : (fs::exists(p2, ec) ? p2 : fs::path());
  if (chosen.empty()) return out;

  std::ifstream ifs(chosen, std::ios::binary);
  if (!ifs) return out;
  std::ostringstream oss;
  oss << ifs.rdbuf();
  auto parsed = Json::parse(oss.str());
  if (!parsed || !parsed->is_object()) return out;

  const Json* servers = parsed->find("mcpServers");
  const Json& map_obj = (servers && servers->is_object()) ? *servers : *parsed;
  for (const auto& [name, cfg] : map_obj.as_object()) {
    if (!cfg.is_object()) continue;
    McpServerConfig mc;
    mc.id = name;
    mc.name = cfg["name"].as_string_or(name);
    mc.description = cfg["description"].as_string_or("");
    mc.url = cfg["url"].as_string_or("");
    mc.command = cfg["command"].as_string_or("");
    mc.cwd = cfg["cwd"].as_string_or("");
    mc.transport = cfg["transport"].as_string_or(mc.url.empty() ? "stdio" : "http");
    if (const Json* args = cfg.find("args"); args && args->is_array()) {
      for (const auto& a : args->as_array()) {
        if (a.is_string()) mc.args.push_back(a.as_string());
      }
    }
    if (const Json* hdrs = cfg.find("headers"); hdrs && hdrs->is_object()) {
      for (const auto& [hk, hv] : hdrs->as_object()) {
        mc.headers.insert_or_assign(hk, hv.is_string() ? hv.as_string() : hv.dump());
      }
    }
    if (const Json* env_obj = cfg.find("env"); env_obj && env_obj->is_object()) {
      for (const auto& [ek, ev] : env_obj->as_object()) {
        mc.env.insert_or_assign(ek, ev.is_string() ? ev.as_string() : ev.dump());
      }
    }
    out.insert_or_assign(name, std::move(mc));
  }
  return out;
}

McpServerConfig ToolRegistry::resolve_env_placeholders(const McpServerConfig& raw,
                                                       const std::map<std::string, std::string>& env) {
  McpServerConfig out = raw;
  out.url = expand_dollar_env(out.url, env);
  for (auto& [k, v] : out.headers) v = expand_dollar_env(v, env);
  for (auto& [k, v] : out.env) v = expand_dollar_env(v, env);
  for (auto& a : out.args) a = expand_dollar_env(a, env);
  return out;
}

std::expected<void, ToolError> ToolRegistry::register_mcp_config(const McpServerConfig& config,
                                                                   const std::vector<std::string>& tool_filter,
                                                                   const ToolContext& ctx) {
  McpServerConfig resolved = resolve_env_placeholders(config, ctx.env);
  if (resolved.cwd.empty() && !ctx.base_dir.empty()) {
    resolved.cwd = ctx.base_dir.string();
  }
  for (const auto& [k, v] : ctx.env) {
    resolved.env.try_emplace(k, v);
  }

  auto client = std::make_shared<McpClient>(resolved, ctx.sandbox);
  auto tools = client->connect_and_discover(tool_filter, client);
  if (!tools) return std::unexpected(tools.error());
  mcp_clients_.push_back(std::move(client));
  for (auto& t : *tools) register_tool(std::move(t));
  return {};
}

std::expected<void, ToolError> ToolRegistry::register_spec(const std::string& raw_spec, const ToolContext& ctx) {
  std::string spec = trim_copy(raw_spec);
  if (spec.empty()) return {};
  std::string lower = to_lower_copy(spec);

  // Built-in standard tools ("builtin:fs", "fs", "builtin:math", "math", "builtin:datetime", "datetime", "builtin:*")
  if (lower.starts_with("builtin:") || lower == "math" || lower == "datetime" || lower == "fs") {
    auto resolved = BuiltinTools::resolve(spec);
    if (!resolved) return std::unexpected(resolved.error());
    for (auto& t : *resolved) register_tool(std::move(t));
    return {};
  }

  // MCP spec: "mcp:<server>[:tool1,tool2]" or "<server>[:tool1,tool2]"
  std::string rem = lower.starts_with("mcp:") ? spec.substr(4) : spec;
  std::string server_name = rem;
  std::vector<std::string> filter;
  size_t colon = rem.find(':');
  if (colon != std::string::npos) {
    server_name = trim_copy(rem.substr(0, colon));
    std::string tools_part = trim_copy(rem.substr(colon + 1));
    size_t start = 0;
    while (start < tools_part.size()) {
      size_t comma = tools_part.find(',', start);
      std::string item = trim_copy(comma == std::string::npos ? tools_part.substr(start)
                                                              : tools_part.substr(start, comma - start));
      if (!item.empty()) filter.push_back(std::move(item));
      if (comma == std::string::npos) break;
      start = comma + 1;
    }
  }

  auto workspace_servers = read_workspace_mcp_servers(ctx.base_dir);
  auto ws_it = workspace_servers.find(server_name);
  if (ws_it != workspace_servers.end()) {
    return register_mcp_config(ws_it->second, filter, ctx);
  }
  if (auto preset = builtin_http_mcp_preset(server_name)) {
    return register_mcp_config(*preset, filter, ctx);
  }

  return std::unexpected(ToolError{"MCP server '" + server_name +
                                   "' not found. Define it inline in Layer [T] or register it in .liate/mcp.json."});
}

std::expected<void, ToolError> ToolRegistry::register_json_specs(const Json& tools_json, const ToolContext& ctx) {
  if (tools_json.is_null()) return {};

  auto extract_mcp_config = [](const std::string& fallback_name, const Json& obj)
      -> std::pair<McpServerConfig, std::vector<std::string>> {
    McpServerConfig mc;
    mc.name = obj["name"].as_string_or(obj["id"].as_string_or(fallback_name));
    mc.id = obj["id"].as_string_or(mc.name);
    mc.description = obj["description"].as_string_or("");
    mc.url = obj["url"].as_string_or("");
    mc.command = obj["command"].as_string_or("");
    mc.cwd = obj["cwd"].as_string_or("");
    mc.transport = obj["transport"].as_string_or(mc.url.empty() ? "stdio" : "http");
    if (obj.contains("allowStateless")) {
      mc.allow_stateless = obj["allowStateless"].as_bool(true);
    }
    if (const Json* a = obj.find("args"); a && a->is_array()) {
      for (const auto& arg : a->as_array()) {
        if (arg.is_string()) mc.args.push_back(arg.as_string());
      }
    }
    if (const Json* h = obj.find("headers"); h && h->is_object()) {
      for (const auto& [hk, hv] : h->as_object()) {
        mc.headers.insert_or_assign(hk, hv.is_string() ? hv.as_string() : hv.dump());
      }
    }
    if (const Json* e = obj.find("env"); e && e->is_object()) {
      for (const auto& [ek, ev] : e->as_object()) {
        mc.env.insert_or_assign(ek, ev.is_string() ? ev.as_string() : ev.dump());
      }
    }
    std::vector<std::string> filter;
    if (const Json* tf = obj.find("tools"); tf && tf->is_array()) {
      for (const auto& item : tf->as_array()) {
        if (item.is_string()) filter.push_back(item.as_string());
      }
    }
    return {std::move(mc), std::move(filter)};
  };

  if (tools_json.is_object()) {
    for (const auto& [key, val] : tools_json.as_object()) {
      if (to_lower_copy(key) == "builtin" && val.is_array()) {
        for (const auto& b : val.as_array()) {
          if (b.is_string()) {
            std::string s = b.as_string();
            auto res = register_spec(s.starts_with("builtin:") ? s : ("builtin:" + s), ctx);
            if (!res) return res;
          }
        }
        continue;
      }
      if (val.is_object() && (val.contains("command") || val.contains("url") || val.contains("transport"))) {
        auto [mc, filter] = extract_mcp_config(key, val);
        auto res = register_mcp_config(mc, filter, ctx);
        if (!res) return res;
      } else if (val.is_string()) {
        auto res = register_spec(val.as_string(), ctx);
        if (!res) return res;
      }
    }
    return {};
  }

  if (!tools_json.is_array()) {
    return std::unexpected(ToolError{"Layer [T] tools must be an array or server map object"});
  }
  for (const auto& item : tools_json.as_array()) {
    if (item.is_string()) {
      auto res = register_spec(item.as_string(), ctx);
      if (!res) return res;
      continue;
    }
    if (item.is_object()) {
      if (item.contains("command") || item.contains("url") || item.contains("transport")) {
        auto [mc, filter] = extract_mcp_config("mcp", item);
        auto res = register_mcp_config(mc, filter, ctx);
        if (!res) return res;
      }
    }
  }
  return {};
}

}  // namespace liate
