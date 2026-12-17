#include "liate/agent.hpp"
#include "liate/tools.hpp"

namespace liate {

McpClient::McpClient(McpServerConfig config, SandboxConfig sandbox)
    : config_(std::move(config)), sandbox_(std::move(sandbox)) {}

McpClient::~McpClient() { close(); }

void McpClient::close() {
  std::lock_guard lock(rpc_mutex_);
  if (handle_ != 0) {
    (void)RustBridge::mcp_disconnect(handle_);
    handle_ = 0;
  }
}

std::expected<std::vector<ToolDefinition>, ToolError> McpClient::connect_and_discover(
    const std::vector<std::string>& tool_filter,
    std::shared_ptr<McpClient> self_ref) {
  std::lock_guard lock(rpc_mutex_);

  if (!config_.url.empty()) {
    auto allowed = SandboxGuard::assert_network_allowed(config_.url, sandbox_);
    if (!allowed) {
      return std::unexpected(ToolError{allowed.error().message, 403});
    }
  }

  Json cfg = Json::object();
  cfg["name"] = Json(config_.name);
  if (!config_.transport.empty()) cfg["transport"] = Json(config_.transport);
  cfg["allowStateless"] = Json(config_.allow_stateless);
  if (!config_.command.empty()) cfg["command"] = Json(config_.command);
  if (!config_.cwd.empty()) cfg["cwd"] = Json(config_.cwd);
  if (!config_.url.empty()) cfg["url"] = Json(config_.url);

  if (!config_.args.empty()) {
    Json arr = Json::array();
    for (const auto& a : config_.args) arr.push_back(Json(a));
    cfg["args"] = std::move(arr);
  }
  if (!config_.headers.empty()) {
    Json hdrs = Json::object();
    for (const auto& [k, v] : config_.headers) hdrs[k] = Json(v);
    cfg["headers"] = std::move(hdrs);
  }
  if (!config_.env.empty()) {
    Json envs = Json::object();
    for (const auto& [k, v] : config_.env) envs[k] = Json(v);
    cfg["env"] = std::move(envs);
  }
  if (!tool_filter.empty()) {
    Json flt = Json::array();
    for (const auto& t : tool_filter) flt.push_back(Json(t));
    cfg["toolFilter"] = std::move(flt);
  }

  auto ffi_res = RustBridge::mcp_connect(cfg.dump());
  if (!ffi_res) {
    return std::unexpected(ToolError{ffi_res.error().message});
  }

  auto parsed = Json::parse(*ffi_res);
  if (!parsed || !parsed->is_object()) {
    return std::unexpected(ToolError{"Invalid JSON envelope from official rmcp Rust bridge"});
  }

  const Json& data = (*parsed)["data"];
  handle_ = static_cast<uint64_t>(data["handle"].as_int(0));
  if (handle_ == 0) {
    return std::unexpected(ToolError{"Official rmcp bridge returned invalid client handle"});
  }

  std::vector<ToolDefinition> out;
  const Json& tools_arr = data["tools"];
  if (tools_arr.is_array()) {
    for (const auto& t : tools_arr.as_array()) {
      std::string name = t["name"].as_string_or("");
      if (name.empty()) continue;
      std::string desc = t["description"].as_string_or("MCP tool " + name);
      Json schema = t["inputSchema"].is_object() ? t["inputSchema"] : Json::object();
      std::shared_ptr<McpClient> keeper = self_ref;
      McpClient* raw_ptr = keeper ? keeper.get() : this;

      out.push_back(ToolDefinition{
          .name = name,
          .description = std::move(desc),
          .parameters = std::move(schema),
          .execute = [keeper, raw_ptr, name](const Json& args, const ToolContext&) {
            return raw_ptr->call_tool(name, args);
          },
      });
    }
  }
  return out;
}

std::expected<std::string, ToolError> McpClient::call_tool(std::string_view tool_name, const Json& arguments) const {
  if (handle_ == 0) {
    return std::unexpected(ToolError{"MCP client is disconnected"});
  }
  Json req = Json::object();
  req["name"] = Json(tool_name);
  req["arguments"] = arguments.is_object() ? arguments : Json::object();

  auto ffi_res = RustBridge::mcp_call_tool(handle_, req.dump());
  if (!ffi_res) {
    return std::unexpected(ToolError{ffi_res.error().message});
  }
  auto parsed = Json::parse(*ffi_res);
  if (!parsed || !parsed->is_object()) {
    return std::unexpected(ToolError{"Invalid call_tool JSON envelope from rmcp Rust bridge"});
  }
  return (*parsed)["data"]["text"].as_string_or("");
}

ToolDefinition ApiToolBuilder::build(ApiToolSpec spec) {
  return ToolDefinition{
      .name = std::move(spec.name),
      .description = std::move(spec.description),
      .parameters = spec.parameters.is_object() ? std::move(spec.parameters) : Json::object(),
      .execute = [method = spec.method, url = spec.url, headers = spec.headers, timeout_ms = spec.timeout_ms](
                     const Json& args, const ToolContext& ctx) -> std::expected<std::string, ToolError> {
        std::string target = url;
        if (args.is_object()) {
          for (const auto& [k, v] : args.as_object()) {
            std::string placeholder = "{" + k + "}";
            std::string val = v.is_string() ? v.as_string() : v.dump();
            size_t pos = 0;
            while ((pos = target.find(placeholder, pos)) != std::string::npos) {
              target.replace(pos, placeholder.size(), val);
              pos += val.size();
            }
          }
        }
        std::string body_str = (method == "GET" || method == "HEAD" || args.is_null()) ? "" : args.dump();
        auto http_res = HttpClient::request(method, target, headers, body_str, timeout_ms, &ctx.sandbox);
        if (!http_res) return std::unexpected(ToolError{http_res.error().message, http_res.error().http_status});
        if (http_res->status_code < 200 || http_res->status_code >= 300) {
          return std::unexpected(
              ToolError{"API tool HTTP " + std::to_string(http_res->status_code) + ": " + http_res->body,
                        http_res->status_code});
        }
        return http_res->body;
      },
  };
}

}  // namespace liate
