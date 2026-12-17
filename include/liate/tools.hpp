#pragma once

#include "liate/env.hpp"
#include "liate/json.hpp"
#include "liate/llm.hpp"

#include <expected>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace liate {

struct ToolError {
  std::string message;
  int code = 0;
};

struct ToolContext {
  SandboxConfig sandbox;
  std::map<std::string, std::string> env;
  std::filesystem::path base_dir = std::filesystem::current_path();
  std::shared_ptr<AgentLogger> logger;
};

/**
 * Layer [T] Tool Definition (Builtin, MCP HTTP/Stdio, API Tool, or Foreign SDK Callback).
 */
struct ToolDefinition {
  std::string name;
  std::string description;
  Json parameters = Json::object();
  std::function<std::expected<std::string, ToolError>(const Json& args, const ToolContext& ctx)> execute;

  Json to_openai_tool() const;
};

/**
 * Built-in Layer [T] Standard Tools (`math`, `datetime`, `fs`).
 */
class BuiltinTools {
 public:
  static ToolDefinition math();
  static ToolDefinition datetime();
  static ToolDefinition fs();
  static std::vector<ToolDefinition> all();
  static std::expected<std::vector<ToolDefinition>, ToolError> resolve(std::string_view name);

  static std::expected<double, ToolError> evaluate_math(std::string_view expression);
};

struct McpServerConfig {
  std::string id;
  std::string name;
  std::string description;
  std::string transport;  // "stdio" or "http"
  bool allow_stateless = true;
  std::string command;
  std::vector<std::string> args;
  std::string cwd;
  std::string url;
  std::map<std::string, std::string> headers;
  std::map<std::string, std::string> env;
  int64_t timeout_ms = 60000;
};

/**
 * RAII C++23 MCP Client backed by the official Tier-1 Rust SDK (`modelcontextprotocol/rust-sdk` `rmcp`).
 * Supports stdio child processes (`cwd` forwarding) and stateless Streamable HTTP (`2026-07-28` + `2025-11-25`).
 */
class McpClient {
 public:
  explicit McpClient(McpServerConfig config, SandboxConfig sandbox = {});
  ~McpClient();

  McpClient(const McpClient&) = delete;
  McpClient& operator=(const McpClient&) = delete;

  std::expected<std::vector<ToolDefinition>, ToolError> connect_and_discover(
      const std::vector<std::string>& tool_filter = {},
      std::shared_ptr<McpClient> self_ref = nullptr);

  std::expected<std::string, ToolError> call_tool(std::string_view tool_name, const Json& arguments) const;
  void close();

  const McpServerConfig& config() const { return config_; }
  uint64_t handle() const { return handle_; }

 private:
  McpServerConfig config_;
  SandboxConfig sandbox_;
  uint64_t handle_ = 0;
  std::mutex rpc_mutex_;
};

struct ApiToolSpec {
  std::string name;
  std::string description;
  std::string method = "GET";
  std::string url;
  std::map<std::string, std::string> headers;
  Json parameters = Json::object();
  int64_t timeout_ms = 30000;
};

class ApiToolBuilder {
 public:
  static ToolDefinition build(ApiToolSpec spec);
};

/**
 * Layer [T] Unified Tool & MCP Registry (Builtin + Inline + MCP Stdio/HTTP + Workspace `.liate/mcp.json`).
 */
class ToolRegistry {
 public:
  void register_tool(ToolDefinition tool);
  std::expected<void, ToolError> register_spec(const std::string& spec, const ToolContext& ctx);
  std::expected<void, ToolError> register_mcp_config(const McpServerConfig& config,
                                                     const std::vector<std::string>& tool_filter,
                                                     const ToolContext& ctx);
  std::expected<void, ToolError> register_json_specs(const Json& tools_json, const ToolContext& ctx);

  bool has_tool(std::string_view name) const;
  std::optional<ToolDefinition> find(std::string_view name) const;
  std::expected<std::string, ToolError> execute(std::string_view name, const Json& args, const ToolContext& ctx) const;

  std::vector<ToolDefinition> tools() const { return tools_; }
  Json to_openai_tools() const;
  void close_all();

  static std::map<std::string, McpServerConfig> read_workspace_mcp_servers(const std::filesystem::path& base_dir);
  static McpServerConfig resolve_env_placeholders(const McpServerConfig& raw,
                                                  const std::map<std::string, std::string>& env);

 private:
  std::vector<ToolDefinition> tools_;
  std::vector<std::shared_ptr<McpClient>> mcp_clients_;
};

}  // namespace liate
